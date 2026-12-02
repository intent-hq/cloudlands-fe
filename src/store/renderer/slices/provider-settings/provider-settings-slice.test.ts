import { describe, expect, it } from 'vitest';
import { getItem } from '@themislib/themis/utils/collections/collection-utils';
import {
  fastModeHydrationStarted,
  fastModeSupportReceived,
  hydrateProviderFastMode,
  setProviderFastMode,
  fastModeWriteSettled,
  enablementPersistRejected,
  ensureEnabledIfUnset,
  initialState as bareInitialState,
  loadEnabledProvidersFromStorage,
  providerSettingsReducer,
  setProviderEnabled,
  setActiveProvider,
  setAtomicDefaultModel,
  activeProviderAccepted,
  atomicDefaultModelAccepted,
  providerSettingsSessionOpened,
  providerSettingsSessionClosed,
  providerSettingsRequestSettled,
  providerSettingsStopped,
  providerPathSaveRequested,
  providerPathSaved,
  providerPathsRequested,
  providerConfiguredPathsLoaded,
  providerPathsLoaded,
  providerPathsFailed,
  type ProviderSettingsState,
} from './provider-settings-slice';
import { providerCatalogLoaded } from '../provider-catalog/provider-catalog-slice';
import { MOCK_PROVIDER_CATALOG } from '../../../../test/fixtures/provider-catalog.fixture';
import {
  hostEnablementAccepted,
  hostExecutionReceived,
} from '../host-execution/host-execution-slice';
import type { HostExecutionContext } from '$shared/types/host-execution';

const HOST_CONTEXT: HostExecutionContext = {
  defaultProviderId: null,
  defaultModelId: null,
  repositoryConnections: [],
  gitCredentialPolicy: {
    provider: 'github',
    protocol: 'https',
    host: 'github.com',
    managedHelperEnabled: false,
    setting: 'sourceControl.github.exposeGitCredentialToChildren',
  },
};

// Most cases exercise the slice after catalog hydration (boot-time contract:
// the provider-catalog seeder lands before any user toggles).
const initialState = providerSettingsReducer(
  bareInitialState,
  providerCatalogLoaded(MOCK_PROVIDER_CATALOG),
);

describe('providerSettingsReducer', () => {
  it('tracks provider requests without superseding writes until the switch is accepted', () => {
    const opened = providerSettingsReducer(initialState, providerSettingsSessionOpened('panel'));
    const request = { id: 'switch', sessionId: 'panel' };
    const requested = providerSettingsReducer(opened, setActiveProvider('codex', request));
    expect(getItem(requested.requests, request.id)).toEqual({
      ...request,
      resource: 'default',
      status: 'pending',
    });
    expect(requested.writeRevisions).toBe(opened.writeRevisions);
    expect(providerSettingsReducer(requested, setActiveProvider('codex'))).toBe(requested);
    expect(
      providerSettingsReducer(
        requested,
        setAtomicDefaultModel({ providerId: 'codex', model: 'a' }),
      ),
    ).toBe(requested);
    const accepted = providerSettingsReducer(requested, activeProviderAccepted('codex'));
    expect(accepted.writeRevisions.default).toBe(1);
    expect(getItem(accepted.requests, request.id)?.status).toBe('pending');
    const atomicAccepted = providerSettingsReducer(
      accepted,
      atomicDefaultModelAccepted({ providerId: 'codex', model: 'a' }),
    );
    expect(atomicAccepted.writeRevisions.default).toBe(2);
  });

  it('rejects stale path reads after a save and permits a fresh read to settle', () => {
    let state = providerSettingsReducer(initialState, providerPathsRequested());
    const staleRevision = state.pathsRevision;
    state = providerSettingsReducer(
      state,
      providerPathSaveRequested('codex', '/new', { id: 'save', sessionId: 'closed' }),
    );
    state = providerSettingsReducer(state, providerPathSaved('codex', '/new'));
    const saved = state;
    const oldPaths = { ...state.paths, configured: { codex: '/old' } };
    expect(providerSettingsReducer(state, providerPathsLoaded(staleRevision, oldPaths))).toBe(
      saved,
    );
    expect(providerSettingsReducer(state, providerPathsFailed(staleRevision))).toBe(saved);
    expect(
      providerSettingsReducer(
        state,
        providerConfiguredPathsLoaded(staleRevision, oldPaths.configured),
      ),
    ).toBe(saved);
    expect(state.requests.ids).toEqual([]);
    state = providerSettingsReducer(state, providerPathsRequested());
    state = providerSettingsReducer(state, providerPathsLoaded(state.pathsRevision, saved.paths));
    expect(state.pathsStatus).toBe('success');
    state = providerSettingsReducer(state, providerPathsRequested());
    state = providerSettingsReducer(state, providerPathsFailed(state.pathsRevision));
    expect(state.pathsStatus).toBe('failure');
  });

  it('keeps a configured-path read visible without completing pending discovery', () => {
    let state = providerSettingsReducer(initialState, providerPathsRequested());
    state = providerSettingsReducer(
      state,
      providerConfiguredPathsLoaded(state.pathsRevision, { codex: '/configured' }),
    );
    expect(state.paths.configured).toEqual({ codex: '/configured' });
    expect(state.pathsStatus).toBe('pending');
    state = providerSettingsReducer(state, providerPathsFailed(state.pathsRevision));
    expect(state.paths.configured).toEqual({ codex: '/configured' });
    expect(state.pathsStatus).toBe('failure');
  });

  it('isolates panel sessions and settles pending outcomes on owner teardown', () => {
    let state = providerSettingsReducer(initialState, providerSettingsSessionOpened('one'));
    const opened = state;
    expect(providerSettingsReducer(state, providerSettingsSessionOpened('one'))).toBe(opened);
    state = providerSettingsReducer(state, providerSettingsSessionOpened('two'));
    state = providerSettingsReducer(
      state,
      providerPathSaveRequested('unsloth', '/first', { id: 'first', sessionId: 'one' }),
    );
    state = providerSettingsReducer(
      state,
      providerPathSaveRequested('codex', '/new', { id: 'save', sessionId: 'two' }),
    );
    state = providerSettingsReducer(state, providerSettingsSessionClosed('one'));
    expect(getItem(state.requests, 'first')).toBeUndefined();
    expect(getItem(state.requests, 'save')?.status).toBe('pending');
    state = providerSettingsReducer(state, providerSettingsStopped());
    expect(getItem(state.requests, 'save')?.status).toBe('cancelled');
    expect(providerSettingsReducer(state, providerSettingsRequestSettled('save', 'success'))).toBe(
      state,
    );
    expect(providerSettingsReducer(state, providerSettingsRequestSettled('first', 'failure'))).toBe(
      state,
    );
  });

  it('should return initial state', () => {
    const state = providerSettingsReducer(undefined, { type: '@@INIT' });
    expect(state).toEqual(bareInitialState);
  });

  // The default-provider (active provider) state moved to the model slice —
  // its guarded hydration/rejection behavior is covered in model-slice.test.ts.

  describe('enabled providers actions', () => {
    it('should enable a provider', () => {
      const state = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      expect(state.enabledProviders['claude-code']).toBe(true);
    });

    it('should disable a provider', () => {
      const prev: ProviderSettingsState = {
        ...initialState,
        enabledProviders: { 'claude-code': true },
      };
      const state = providerSettingsReducer(
        prev,
        setProviderEnabled({ providerId: 'claude-code', enabled: false }),
      );
      expect(state.enabledProviders['claude-code']).toBe(false);
    });

    it('should not mutate previous state when setting provider enabled', () => {
      const prev: ProviderSettingsState = {
        ...initialState,
        enabledProviders: { 'claude-code': true },
      };
      providerSettingsReducer(
        prev,
        setProviderEnabled({ providerId: 'claude-code', enabled: false }),
      );
      expect(prev.enabledProviders['claude-code']).toBe(true);
    });

    it('should enable provider if unset', () => {
      const state = providerSettingsReducer(initialState, ensureEnabledIfUnset('claude-code'));
      expect(state.enabledProviders['claude-code']).toBe(true);
    });

    it('should not change provider if already set', () => {
      const prev: ProviderSettingsState = {
        ...initialState,
        enabledProviders: { 'claude-code': false },
      };
      const state = providerSettingsReducer(prev, ensureEnabledIfUnset('claude-code'));
      expect(state).toBe(prev);
    });

    it('should bulk load providers', () => {
      const providers = { 'claude-code': true, codex: false };
      const state = providerSettingsReducer(
        initialState,
        loadEnabledProvidersFromStorage(providers),
      );
      expect(state.enabledProviders).toEqual(providers);
    });

    it('should set enabled state for auggie (disableable)', () => {
      const state = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'auggie', enabled: false }),
      );
      expect(state.enabledProviders['auggie']).toBe(false);
    });
  });

  describe('boot settings hydration vs local intent (monorepo#1986)', () => {
    it('keeps a just-enabled provider when a stale boot snapshot hydrates afterwards', () => {
      const clicked = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      const hydrated = providerSettingsReducer(
        clicked,
        loadEnabledProvidersFromStorage({ auggie: true }),
      );
      expect(hydrated.enabledProviders).toEqual({ auggie: true, 'claude-code': true });
    });

    it('keeps newer local intent over a conflicting hydration until the daemon confirms', () => {
      const clicked = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      const conflicting = providerSettingsReducer(
        clicked,
        loadEnabledProvidersFromStorage({ 'claude-code': false }),
      );
      expect(conflicting.enabledProviders['claude-code']).toBe(true);
    });

    it('ignores a host reply the host slice did not accept', () => {
      const clicked = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      const stale = providerSettingsReducer(
        clicked,
        hostExecutionReceived('old', 0, { ...HOST_CONTEXT, enabledProviderIds: ['claude-code'] }),
      );
      expect(stale.pendingEnablementOverrides).toEqual({ 'claude-code': true });
    });

    it('records when the daemon has no saved map', () => {
      const absent = providerSettingsReducer(initialState, loadEnabledProvidersFromStorage(null));
      expect(absent.enabledProvidersSaved).toBe(false);
      const saved = providerSettingsReducer(absent, loadEnabledProvidersFromStorage({}));
      expect(saved.enabledProvidersSaved).toBe(true);
    });

    it("retires a toggle only once the host's enabled list confirms it", () => {
      const clicked = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      const echoed = providerSettingsReducer(
        clicked,
        loadEnabledProvidersFromStorage({ 'claude-code': true }),
      );
      expect(echoed.pendingEnablementOverrides).toEqual({ 'claude-code': true });
      const stale = providerSettingsReducer(echoed, hostEnablementAccepted(['codex']));
      expect(stale.pendingEnablementOverrides).toEqual({ 'claude-code': true });
      const confirmed = providerSettingsReducer(stale, hostEnablementAccepted(['claude-code']));
      expect(confirmed.pendingEnablementOverrides).toEqual({});
      // A later daemon-originated disable (another window) applies verbatim.
      const disabled = providerSettingsReducer(
        confirmed,
        loadEnabledProvidersFromStorage({ 'claude-code': false }),
      );
      expect(disabled.enabledProviders['claude-code']).toBe(false);
    });

    it('retires the pending override on daemon rejection so later hydrations apply verbatim', () => {
      const clicked = providerSettingsReducer(
        initialState,
        setProviderEnabled({ providerId: 'claude-code', enabled: true }),
      );
      expect(clicked.pendingEnablementOverrides).toEqual({ 'claude-code': true });
      // The daemon rejected the write — the saga retires the override. The
      // local map keeps the click's value until the next hydration.
      const rejected = providerSettingsReducer(clicked, enablementPersistRejected('claude-code'));
      expect(rejected.pendingEnablementOverrides).toEqual({});
      expect(rejected.enabledProviders['claude-code']).toBe(true);
      // A daemon-originated hydration (e.g. another window's change) now
      // applies verbatim instead of being masked by the rejected click.
      const hydrated = providerSettingsReducer(
        rejected,
        loadEnabledProvidersFromStorage({ 'claude-code': false }),
      );
      expect(hydrated.enabledProviders['claude-code']).toBe(false);
    });

    it('ignores a rejection for a provider with no pending override', () => {
      const prev = providerSettingsReducer(
        initialState,
        loadEnabledProvidersFromStorage({ 'claude-code': true }),
      );
      const state = providerSettingsReducer(prev, enablementPersistRejected('claude-code'));
      expect(state).toBe(prev);
    });

    it('hydrates verbatim when a non-disableable provider click was a reducer no-op', () => {
      const prev: ProviderSettingsState = {
        ...initialState,
        nonDisableableProviderIds: ['claude-code'],
      };
      const clicked = providerSettingsReducer(
        prev,
        setProviderEnabled({ providerId: 'claude-code', enabled: false }),
      );
      const hydrated = providerSettingsReducer(
        clicked,
        loadEnabledProvidersFromStorage({ auggie: true }),
      );
      expect(hydrated.enabledProviders).toEqual({ auggie: true });
    });
  });
});

describe('provider Fast mode state', () => {
  it('defaults off and rejects edits before the daemon advertises the setting', () => {
    expect(initialState.fastMode.confirmed).toEqual({});
    expect(providerSettingsReducer(initialState, setProviderFastMode('codex', true))).toBe(
      initialState,
    );
  });
  it('accepts profile references of Fast mode providers only', () => {
    const supported = providerSettingsReducer(initialState, fastModeSupportReceived(true));
    const state = providerSettingsReducer(
      supported,
      setProviderFastMode('claude-code@pwork', true),
    );
    expect(state.fastMode.pending['claude-code@pwork']?.enabled).toBe(true);
    for (const ref of ['auggie@pwork', 'codex@', 'codex@Bad Id', 'claude-code@a@b']) {
      expect(providerSettingsReducer(supported, setProviderFastMode(ref, true))).toBe(supported);
    }
  });
  it('keeps newer pending intent across hydration and settlement of an older edit', () => {
    let state = providerSettingsReducer(initialState, fastModeSupportReceived(true));
    state = providerSettingsReducer(state, setProviderFastMode('codex', true));
    const first = state.fastMode.pending.codex.editId;
    state = providerSettingsReducer(state, setProviderFastMode('codex', false));
    state = providerSettingsReducer(
      state,
      hydrateProviderFastMode({ codex: true, 'claude-code': true }, 4),
    );
    state = providerSettingsReducer(state, fastModeWriteSettled('codex', first));
    expect(state.fastMode.pending.codex.enabled).toBe(false);
    expect(state.fastMode.confirmed).toEqual({ codex: true, 'claude-code': true });
    expect(providerSettingsReducer(state, hydrateProviderFastMode({}, 3))).toBe(state);
    expect(providerSettingsReducer(state, hydrateProviderFastMode({}))).toBe(state);
    state = providerSettingsReducer(
      state,
      fastModeWriteSettled('codex', state.fastMode.pending.codex.editId),
    );
    expect(state.fastMode.pending).toEqual({});
    state = providerSettingsReducer(state, fastModeHydrationStarted());
    expect(state.fastMode).toEqual(initialState.fastMode);
  });
});
