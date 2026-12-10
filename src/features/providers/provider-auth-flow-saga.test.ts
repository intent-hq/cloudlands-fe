import { runSaga, stdChannel } from 'redux-saga';
import { describe, expect, it, vi } from 'vitest';
import {
  parseProviderAuthFlowSnapshot,
  type ProviderAuthCallbackRelayResult,
  type ProviderAuthFlowSnapshot,
} from '$shared/provider-auth-flow';
import {
  checkSingleProviderRequested,
  providerLoginTerminalFallbackRequested,
} from '$store/renderer/slices/agent-availability/agent-availability-slice';
import {
  providerProfileCheckRequested,
  providerProfileSavedFolderSignInRequested,
  providerProfilesRequested,
  providerSettingsSessionOpened,
} from '$store/renderer/slices/provider-settings/provider-settings-slice';
import { hostExecutionConnectionChanged } from '$store/renderer/slices/host-execution/host-execution-slice';
import { stashAuthFlowCode } from './auth-flow-code-stash';
import {
  claudeAuthFlowClosed,
  claudeAuthFlowEventReceived,
  claudeAuthFlowOpenBrowserRequested,
  claudeAuthFlowRequested,
  claudeAuthFlowSubmitCodeRequested,
  claudeAuthFlowUseTerminalRequested,
  initialProviderAuthFlowState,
  providerAuthFlowReducer,
  type ProviderAuthFlowState,
} from './provider-auth-flow-slice';
import { providerAuthFlowSaga, type ProviderAuthFlowSagaDeps } from './provider-auth-flow-saga';

function makeSnapshot(patch: Partial<ProviderAuthFlowSnapshot> = {}): ProviderAuthFlowSnapshot {
  return {
    flowId: 'auth-flow-1',
    providerId: 'claude-code',
    mode: 'authLogin',
    phase: 'preparing',
    acceptsCode: false,
    ...patch,
  };
}

function createHarness(
  options: {
    isLocal?: boolean;
    deps?: Partial<ProviderAuthFlowSagaDeps>;
  } = {},
) {
  let sliceState: ProviderAuthFlowState = initialProviderAuthFlowState;
  const dispatched: Array<{ type: string; payload?: unknown }> = [];
  const channel = stdChannel();
  const isLocal = options.isLocal ?? true;

  const deps: ProviderAuthFlowSagaDeps = {
    isSupported: vi.fn().mockResolvedValue(true),
    startFlow: vi.fn().mockResolvedValue(makeSnapshot()),
    submitCode: vi.fn().mockResolvedValue({ ok: true, accepted: true }),
    deliverCallback: vi.fn().mockResolvedValue({ ok: true, delivered: true }),
    cancelFlow: vi.fn().mockResolvedValue({ ok: true, cancelled: true }),
    openExternalUrl: vi.fn().mockResolvedValue(undefined),
    canRelayCallback: vi.fn().mockReturnValue(true),
    bindCallbackRelay: vi.fn().mockResolvedValue({ ok: true, listening: true }),
    waitCallbackRelay: vi.fn().mockResolvedValue({ ok: false, reason: 'stopped' }),
    stopCallbackRelay: vi.fn().mockResolvedValue({ ok: true }),
    invalidateAuthStatus: vi.fn(),
    notifySuccess: vi.fn(),
    ...options.deps,
  };

  const getState = () => ({
    providerAuthFlow: sliceState,
    daemonHealth: {
      hostLocality: isLocal ? 'local' : 'remote',
      transport: isLocal ? { mode: 'sidecar-uds' } : { mode: 'external-ws' },
    },
  });

  const dispatch = (action: { type: string; payload?: unknown }) => {
    dispatched.push(action);
    sliceState = providerAuthFlowReducer(sliceState, action as never);
    channel.put(action);
    return action;
  };

  const task = runSaga({ channel, dispatch, getState }, providerAuthFlowSaga, deps);

  return {
    deps,
    dispatched,
    dispatch,
    getSlice: () => sliceState,
    async close() {
      task.cancel();
      await task.toPromise();
    },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 15));

describe('providerAuthFlowSaga', () => {
  it('opens browser once on local daemon and refreshes provider availability on success', async () => {
    const h = createHarness({ isLocal: true });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      expect(h.deps.startFlow).toHaveBeenCalledWith({
        providerId: 'claude-code',
        mode: 'authLogin',
      });

      const waiting = makeSnapshot({
        phase: 'awaiting_browser',
        browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
        manualAuthUrl: 'https://claude.ai/oauth/authorize?z-abc',
        callbackPort: 43905,
        acceptsCode: true,
      });
      h.dispatch(claudeAuthFlowEventReceived(waiting));
      await flush();

      // Local daemon: browser opened directly, no Electron loopback relay needed.
      expect(h.deps.openExternalUrl).toHaveBeenCalledTimes(1);
      expect(h.deps.openExternalUrl).toHaveBeenCalledWith(waiting.browserAuthUrl);
      expect(h.deps.bindCallbackRelay).not.toHaveBeenCalled();

      // Duplicate awaiting_browser update does not re-open the browser.
      h.dispatch(claudeAuthFlowEventReceived(waiting));
      await flush();
      expect(h.deps.openExternalUrl).toHaveBeenCalledTimes(1);

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'succeeded',
            providerRef: 'claude-code',
            identity: { email: 'alex@example.com' },
          }),
        ),
      );
      await flush();

      expect(h.deps.invalidateAuthStatus).toHaveBeenCalledWith('claude-code');
      expect(h.dispatched).toContainEqual(
        expect.objectContaining({
          type: checkSingleProviderRequested.type,
          payload: ['claude-code'],
        }),
      );
      expect(h.deps.notifySuccess).toHaveBeenCalledTimes(1);
    } finally {
      await h.close();
    }
  });

  it('binds Electron loopback relay BEFORE opening browser on a remote daemon and forwards callback', async () => {
    const order: string[] = [];
    const h = createHarness({
      isLocal: false,
      deps: {
        bindCallbackRelay: vi.fn().mockImplementation(async () => {
          order.push('bind');
          return { ok: true, listening: true };
        }),
        waitCallbackRelay: vi.fn().mockImplementation(async () => {
          order.push('wait');
          return {
            ok: true,
            query: 'code=remoteCode&state=remoteState',
          };
        }),
        openExternalUrl: vi.fn().mockImplementation(async () => {
          order.push('open');
        }),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
            callbackPort: 45123,
            acceptsCode: true,
          }),
        ),
      );
      await flush();

      expect(h.deps.bindCallbackRelay).toHaveBeenCalledWith(45123);
      expect(h.deps.waitCallbackRelay).toHaveBeenCalledWith(45123);
      expect(order.indexOf('bind')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('bind')).toBeLessThan(order.indexOf('open'));
      expect(h.deps.deliverCallback).toHaveBeenCalledWith(
        'auth-flow-1',
        'code=remoteCode&state=remoteState',
      );
    } finally {
      await h.close();
    }
  });

  it('falls back to manualAuthUrl without opening localhost callback when remote relay bind fails', async () => {
    const h = createHarness({
      isLocal: false,
      deps: {
        bindCallbackRelay: vi.fn().mockResolvedValue({ ok: false, reason: 'port-in-use' }),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
            manualAuthUrl: 'https://claude.ai/oauth/authorize?z-manual',
            callbackPort: 45123,
            acceptsCode: true,
          }),
        ),
      );
      await flush();

      expect(h.getSlice().relayUnavailable).toBe(true);
      expect(h.deps.openExternalUrl).toHaveBeenCalledWith(
        'https://claude.ai/oauth/authorize?z-manual',
      );
      expect(h.deps.waitCallbackRelay).not.toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('submits stashed code without storing it in Redux state and refreshes setupToken profiles', async () => {
    const h = createHarness({
      deps: {
        startFlow: vi.fn().mockResolvedValue(
          makeSnapshot({
            mode: 'setupToken',
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?scope=user%3Ainference',
            acceptsCode: true,
          }),
        ),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'setupToken', profileName: 'Claude Max' },
          { kind: 'setupToken', providerId: 'claude-code', profileName: 'Claude Max' },
        ),
      );
      await flush();

      stashAuthFlowCode('secret-code#secret-state');
      h.dispatch(claudeAuthFlowSubmitCodeRequested());
      await flush();

      expect(h.deps.submitCode).toHaveBeenCalledWith('auth-flow-1', 'secret-code#secret-state');
      // Code must never appear anywhere in Redux state or dispatched action payloads.
      expect(JSON.stringify(h.getSlice())).not.toContain('secret-code');
      expect(JSON.stringify(h.dispatched)).not.toContain('secret-code');

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            mode: 'setupToken',
            phase: 'succeeded',
            profileId: 'prof-123',
            providerRef: 'claude-code@prof-123',
          }),
        ),
      );
      await flush();

      expect(h.dispatched).toContainEqual(
        expect.objectContaining({ type: providerProfilesRequested.type }),
      );
      expect(h.dispatched).toContainEqual(
        expect.objectContaining({
          type: providerProfileCheckRequested.type,
          payload: ['prof-123'],
        }),
      );
    } finally {
      await h.close();
    }
  });

  it('cancels the active flow and falls back to terminal on Use terminal instead', async () => {
    const h = createHarness();
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin', profileId: 'p-work' },
          {
            kind: 'profileFolderLogin',
            providerId: 'claude-code',
            profileId: 'p-work',
            profileName: 'Work',
          },
        ),
      );
      await flush();

      h.dispatch(claudeAuthFlowUseTerminalRequested());
      await flush();

      expect(h.deps.cancelFlow).toHaveBeenCalledWith('auth-flow-1');
      expect(h.getSlice().open).toBe(false);
      expect(h.dispatched).toContainEqual(
        expect.objectContaining({
          type: providerProfileSavedFolderSignInRequested.type,
          payload: [
            expect.objectContaining({
              profileId: 'p-work',
              useTerminal: true,
            }),
          ],
        }),
      );
    } finally {
      await h.close();
    }
  });

  it('falls back to default terminal login when requested from defaultLogin origin', async () => {
    const h = createHarness();
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(claudeAuthFlowUseTerminalRequested());
      await flush();

      expect(h.dispatched).toContainEqual(
        expect.objectContaining({
          type: providerLoginTerminalFallbackRequested.type,
          payload: ['claude-code'],
        }),
      );
    } finally {
      await h.close();
    }
  });

  it('parses the minimal §5.62 ProviderAuthFlowSnapshot without extra timestamp fields', () => {
    const parsed = parseProviderAuthFlowSnapshot({
      flowId: 'auth-flow-1',
      providerId: 'claude-code',
      mode: 'authLogin',
      phase: 'preparing',
      acceptsCode: false,
    });
    expect(parsed).toEqual({
      flowId: 'auth-flow-1',
      providerId: 'claude-code',
      mode: 'authLogin',
      phase: 'preparing',
      acceptsCode: false,
    });
  });

  it('keeps observing close and success events while a remote relay is still pending', async () => {
    const h = createHarness({
      isLocal: false,
      deps: {
        // Relay stays pending until stopped or timed out.
        waitCallbackRelay: vi.fn(() => new Promise<ProviderAuthCallbackRelayResult>(() => {})),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
            callbackPort: 45123,
            acceptsCode: true,
          }),
        ),
      );
      await flush();

      expect(h.deps.bindCallbackRelay).toHaveBeenCalledWith(45123);
      expect(h.deps.waitCallbackRelay).toHaveBeenCalledWith(45123);

      // Closing the dialog while the relay is still pending must still cancel the flow and stop the relay.
      h.dispatch(claudeAuthFlowClosed());
      await flush();

      expect(h.deps.cancelFlow).toHaveBeenCalledWith('auth-flow-1');
      expect(h.deps.stopCallbackRelay).toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('cancels the daemon flow and never opens browser if closed while startFlow is pending', async () => {
    let resolveStart!: (snap: ProviderAuthFlowSnapshot) => void;
    const h = createHarness({
      deps: {
        startFlow: vi.fn(
          () =>
            new Promise<ProviderAuthFlowSnapshot>((resolve) => {
              resolveStart = resolve;
            }),
        ),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(claudeAuthFlowClosed());
      await flush();

      resolveStart(
        makeSnapshot({
          flowId: 'auth-flow-late',
          phase: 'awaiting_browser',
          browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
          acceptsCode: true,
        }),
      );
      await flush();

      expect(h.deps.openExternalUrl).not.toHaveBeenCalled();
      expect(h.deps.cancelFlow).toHaveBeenCalledWith('auth-flow-late');
    } finally {
      await h.close();
    }
  });

  it('cancels the daemon flow when the dialog is closed mid-flow', async () => {
    const h = createHarness();
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(claudeAuthFlowClosed());
      await flush();

      expect(h.deps.cancelFlow).toHaveBeenCalledWith('auth-flow-1');
      expect(h.deps.stopCallbackRelay).toHaveBeenCalled();
    } finally {
      await h.close();
    }
  });

  it('prefers manualAuthUrl and marks relayUnavailable on a remote browser client without relay', async () => {
    const h = createHarness({
      isLocal: false,
      deps: {
        canRelayCallback: vi.fn().mockReturnValue(false),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
            manualAuthUrl: 'https://claude.ai/oauth/authorize?z-manual',
            callbackPort: 45123,
            acceptsCode: true,
          }),
        ),
      );
      await flush();

      expect(h.deps.bindCallbackRelay).not.toHaveBeenCalled();
      expect(h.deps.openExternalUrl).toHaveBeenCalledWith(
        'https://claude.ai/oauth/authorize?z-manual',
      );
      expect(h.getSlice().relayUnavailable).toBe(true);
    } finally {
      await h.close();
    }
  });

  it('starts the remote callback relay when browserAuthUrl arrives after manualAuthUrl', async () => {
    const h = createHarness({
      isLocal: false,
      deps: {
        waitCallbackRelay: vi.fn().mockResolvedValue({
          ok: true,
          query: 'code=lateCode&state=lateState',
        }),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      // First stdout event only carries manualAuthUrl (no callbackPort yet).
      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            manualAuthUrl: 'https://claude.ai/oauth/authorize?z-manual',
            acceptsCode: true,
          }),
        ),
      );
      await flush();
      expect(h.deps.bindCallbackRelay).not.toHaveBeenCalled();

      // Second event arrives 50ms later with browserAuthUrl + callbackPort from $BROWSER shim.
      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?code=true',
            manualAuthUrl: 'https://claude.ai/oauth/authorize?z-manual',
            callbackPort: 45123,
            acceptsCode: true,
          }),
        ),
      );
      await flush();

      expect(h.deps.bindCallbackRelay).toHaveBeenCalledWith(45123);
      expect(h.deps.waitCallbackRelay).toHaveBeenCalledWith(45123);
      expect(h.deps.deliverCallback).toHaveBeenCalledWith(
        'auth-flow-1',
        'code=lateCode&state=lateState',
      );

      // Reopening primary link also re-ensures relay when previous relay finished.
      h.dispatch(claudeAuthFlowOpenBrowserRequested('primary'));
      await flush();
      expect(h.deps.openExternalUrl).toHaveBeenCalledWith(
        'https://claude.com/cai/oauth/authorize?code=true',
      );
    } finally {
      await h.close();
    }
  });

  it('acts on an early awaiting_browser event that arrived before startFlow resolved', async () => {
    let resolveStart!: (snap: ProviderAuthFlowSnapshot) => void;
    const h = createHarness({
      isLocal: true,
      deps: {
        startFlow: vi.fn(
          () =>
            new Promise<ProviderAuthFlowSnapshot>((resolve) => {
              resolveStart = resolve;
            }),
        ),
      },
    });
    try {
      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      // Early event arrives while startFlow RPC is still in flight.
      h.dispatch(
        claudeAuthFlowEventReceived(
          makeSnapshot({
            flowId: 'auth-flow-early',
            phase: 'awaiting_browser',
            browserAuthUrl: 'https://claude.com/cai/oauth/authorize?early=1',
            acceptsCode: true,
          }),
        ),
      );

      resolveStart(makeSnapshot({ flowId: 'auth-flow-early', phase: 'preparing' }));
      await flush();

      expect(h.deps.openExternalUrl).toHaveBeenCalledWith(
        'https://claude.com/cai/oauth/authorize?early=1',
      );
    } finally {
      await h.close();
    }
  });

  it('resets state and capabilityKnown, and stops relay on hostExecutionConnectionChanged', async () => {
    const isSupported = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const h = createHarness({
      isLocal: false,
      deps: {
        isSupported,
        waitCallbackRelay: vi.fn(() => new Promise<ProviderAuthCallbackRelayResult>(() => {})),
      },
    });
    try {
      h.dispatch(providerSettingsSessionOpened('settings'));
      await flush();
      expect(h.getSlice().supported).toBe(true);
      expect(h.getSlice().capabilityKnown).toBe(true);

      h.dispatch(
        claudeAuthFlowRequested(
          { providerId: 'claude-code', mode: 'authLogin' },
          { kind: 'defaultLogin', providerId: 'claude-code' },
        ),
      );
      await flush();

      h.dispatch(hostExecutionConnectionChanged('other-daemon'));
      await flush();

      expect(h.getSlice().open).toBe(false);
      expect(h.getSlice().supported).toBe(false);
      expect(h.getSlice().capabilityKnown).toBe(false);
      expect(h.deps.stopCallbackRelay).toHaveBeenCalled();
      expect(h.deps.cancelFlow).not.toHaveBeenCalled();

      // Next capability check queries the new daemon cleanly.
      h.dispatch(providerSettingsSessionOpened('settings'));
      await flush();
      expect(h.getSlice().supported).toBe(false);
      expect(h.getSlice().capabilityKnown).toBe(true);
    } finally {
      await h.close();
    }
  });
});
