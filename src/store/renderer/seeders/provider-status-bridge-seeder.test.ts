/**
 * Wire-contract tests for the provider status bridge seeder.
 *
 * Asserts `providers:get-availability` and `providers:check-single` forward
 * to the canonical daemon probes (`host.checkAuggie`,
 * `host.toolAvailability`, `host.findBinary`,
 * `host.providerAuthStatus` — PROTOCOL §5.14 / intent-hq/intentd#339) and
 * derive HONEST status from the responses: uninstalled / unauthenticated
 * states surface as-is, no mock@example.com fake positives, and the FE never
 * runs an auth-check command via `host.exec` itself.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const authority = vi.hoisted(() => ({ state: {} as object }));
const providerLifecycle = vi.hoisted(() => {
  const notifications = new Set<(notification: { method: string; params?: unknown }) => void>();
  const reconnected = new Set<() => void>();
  return {
    addNotification(handler: (notification: { method: string; params?: unknown }) => void) {
      notifications.add(handler);
      return () => {
        notifications.delete(handler);
      };
    },
    addReconnected(handler: () => void) {
      reconnected.add(handler);
      return () => {
        reconnected.delete(handler);
      };
    },
    notification(notification: { method: string; params?: unknown }) {
      for (const handler of notifications) handler(notification);
    },
    reconnected() {
      for (const handler of reconnected) handler();
    },
  };
});

// FAKE transport only: the daemon bridge is mocked so no IPC ever fires.
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    onBackendNotification: vi.fn((handler) => providerLifecycle.addNotification(handler)),
    onBackendReconnected: vi.fn((handler) => providerLifecycle.addReconnected(handler)),
  }),
);

// The seeder reads known provider ids / gating metadata from the
// providerCatalog slice — provide a hydrated §5.38-shaped mock state without
// booting the full store (whose middleware would drag in live services).
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const { initialState, providerCatalogLoaded, providerCatalogReducer } =
    await import('$store/renderer/slices/provider-catalog/provider-catalog-slice');
  const { MOCK_CURSOR_PROVIDER, MOCK_DSH_PROVIDER, MOCK_PROVIDER_CATALOG } =
    await import('../../../test/fixtures/provider-catalog.fixture');
  const providerCatalog = providerCatalogReducer(
    initialState,
    providerCatalogLoaded({
      providers: [...MOCK_PROVIDER_CATALOG.providers, MOCK_CURSOR_PROVIDER, MOCK_DSH_PROVIDER],
    }),
  );
  return createAppStoreMockModule({ state: () => ({ ...authority.state, providerCatalog }) });
});

import { backendRequest } from '$lib/client/live/backend-transport';
import {
  __resetProviderAuthStatusForTests,
  getProviderAuthVerdicts,
} from '$features/providers/provider-auth-status.client';
import { mockInvoke } from '$shared/ipc-mock-router';
import { AUGGIE_CHANNELS, PROVIDERS_CHANNELS } from '$shared/ipc/channels';
import { CLAUDE_CODE_NPX_MISSING_WARNING } from '$shared/constants/claude-code';
import { CODEX_ADAPTER_MISSING_WARNING } from '$shared/constants/codex';
import {
  PROVIDER_AVAILABILITY_KEY_TO_ID,
  type ProviderAvailabilityResult,
  type ProviderStatus,
} from '$shared/types/provider-availability';

const mockedRequest = vi.mocked(backendRequest);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

/** Route daemon methods to canned PROTOCOL-shaped responses. */
type MethodResponses = Record<string, unknown | ((params: unknown) => unknown)>;
function routeDaemon(responses: MethodResponses): void {
  responses = { 'host.providerDiscovery': { providers: [] }, ...responses };
  const findBinary = responses['host.findBinary'];
  // Single checks resolve binaries through one tool lookup; derive it from a
  // test's per-binary answers.
  if (findBinary !== undefined && !('host.toolAvailability' in responses))
    responses['host.toolAvailability'] = async (params: unknown) => ({
      tools: Object.fromEntries(
        await Promise.all(
          (params as { tools: string[] }).tools.map(async (name) => [
            name,
            typeof findBinary === 'function'
              ? await (findBinary as (p: unknown) => unknown)({ name })
              : findBinary,
          ]),
        ),
      ),
    });
  mockedRequest.mockImplementation(async (method: string, params?: unknown) => {
    if (!(method in responses)) throw new Error(`unexpected daemon method: ${method}`);
    const entry = responses[method];
    return typeof entry === 'function' ? (entry as (p: unknown) => unknown)(params) : entry;
  });
}

/** All-tools-unavailable `host.toolAvailability` body. */
const NO_TOOLS = {
  tools: {
    claude: { available: false },
    codex: { available: false },
    cortex: { available: false },
    opencode: { available: false },
    pi: { available: false },
    droid: { available: false },
    grok: { available: false },
    unsloth: { available: false },
    'codex-acp': { available: false },
    npx: { available: false },
  },
};

/** Provider ids the daemon's providerAuthStatus sweep covers. */
const AUTH_PROVIDER_IDS = [
  'auggie',
  'claude-code',
  'codex',
  'opencode',
  'pi',
  'droid',
  'grok',
] as const;

/**
 * PROTOCOL-shaped `host.providerAuthStatus` sweep response: every provider
 * defaults to the wire's `null` (unknown) unless overridden.
 */
function authSweep(
  verdicts: Partial<Record<(typeof AUTH_PROVIDER_IDS)[number], boolean | null>> = {},
) {
  return {
    providers: AUTH_PROVIDER_IDS.map((id) => ({
      id,
      authenticated: verdicts[id] ?? null,
    })),
  };
}

/** Single-provider `host.providerAuthStatus` response. */
function authOne(id: string, authenticated: boolean | null) {
  return { providers: [{ id, authenticated }] };
}

type Envelope<T> = { success: boolean; data?: T; error?: string };

/** Binaries the seeder asked the daemon to resolve. */
const toolLookups = () =>
  mockedRequest.mock.calls
    .filter(([method]) => method === 'host.toolAvailability')
    .flatMap(([, params]) => (params as { tools: string[] }).tools);

describe('provider-status-bridge-seeder', () => {
  it.each([true, false, null])(
    'uses daemon discovery and preserves Antigravity auth=%s in the renderer bridge',
    async (authenticated) => {
      routeDaemon({
        'host.providerDiscovery': {
          providers: [
            { id: 'antigravity', installed: true, resolvedPath: '/configured/agy_acp_server.par' },
          ],
        },
        'host.providerAuthStatus': authOne('antigravity', authenticated),
      });
      const response = await mockInvoke<Envelope<{ authenticated?: boolean }>>(
        PROVIDERS_CHANNELS.CHECK_SINGLE,
        { providerId: 'antigravity', force: true },
      );
      expect(response).toMatchObject({
        success: true,
        data: { available: true, hasNpxFallback: false },
      });
      expect(response.data?.authenticated).toBe(authenticated ?? undefined);
      expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
      expect(mockedRequest).not.toHaveBeenCalledWith('host.exec', expect.anything());
    },
  );
  it.each([true, false, null])(
    'uses daemon discovery for Cursor and preserves auth=%s',
    async (authenticated) => {
      routeDaemon({
        'host.providerDiscovery': {
          providers: [
            { id: 'cursor', installed: true, resolvedPath: '/usr/local/bin/cursor-agent' },
          ],
        },
        'host.providerAuthStatus': authOne('cursor', authenticated),
      });
      const response = await mockInvoke<Envelope<{ available: boolean; authenticated?: boolean }>>(
        PROVIDERS_CHANNELS.CHECK_SINGLE,
        { providerId: 'cursor', force: true },
      );
      expect(response).toMatchObject({
        success: true,
        providerId: 'cursor',
        data: { available: true },
      });
      expect(response.data?.authenticated).toBe(authenticated ?? undefined);
      expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
    },
  );

  it.each([
    ['not installed', { id: 'cursor', installed: false, resolvedPath: null }],
    ['gated off', { id: 'cursor', installed: true, gatedOff: 'feature' }],
    ['absent from an older daemon', undefined],
  ])('reports Cursor unavailable when %s, without an auth probe', async (_label, row) => {
    routeDaemon({ 'host.providerDiscovery': { providers: row ? [row] : [] } });
    const response = await mockInvoke<Envelope<{ available: boolean; authenticated?: boolean }>>(
      PROVIDERS_CHANNELS.CHECK_SINGLE,
      { providerId: 'cursor', force: true },
    );
    expect(response).toEqual({ success: true, providerId: 'cursor', data: { available: false } });
    expect(mockedRequest).not.toHaveBeenCalledWith('host.providerAuthStatus', expect.anything());
    expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
  });

  const GROK_REASON =
    'cursor-agent runs the Grok agent host (grok-agent 1.4.2), not the Cursor CLI. Run "cursor-agent update --channel cursor" to switch back.';

  it.each([PROVIDERS_CHANNELS.CHECK_SINGLE, PROVIDERS_CHANNELS.GET_AVAILABILITY])(
    'surfaces a refused Cursor CLI as unsupported guidance, not not-installed, through %s',
    async (channel) => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
        'host.providerDiscovery': {
          providers: [
            {
              id: 'cursor',
              installed: false,
              resolvedPath: '/home/u/.local/bin/cursor-agent',
              cliVersion: 'grok-agent 1.4.2',
              unavailableReason: GROK_REASON,
            },
          ],
        },
      });
      const response = await mockInvoke<
        Envelope<ProviderAvailabilityResult & { available: boolean }>
      >(
        channel,
        channel === PROVIDERS_CHANNELS.CHECK_SINGLE
          ? { providerId: 'cursor', force: true }
          : undefined,
      );
      const status =
        channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
          ? response.data?.providers.cursor
          : response.data;
      expect(status).toEqual({
        available: false,
        version: 'grok-agent 1.4.2',
        unavailableReason: GROK_REASON,
        warning: `Cursor CLI unsupported: ${GROK_REASON}`,
      });
    },
  );

  it('reports the Cursor CLI version for an installed Cursor', async () => {
    routeDaemon({
      'host.providerDiscovery': {
        providers: [{ id: 'cursor', installed: true, cliVersion: '2026.11.05-86047df' }],
      },
      'host.providerAuthStatus': authOne('cursor', true),
    });
    const response = await mockInvoke<Envelope<{ available: boolean }>>(
      PROVIDERS_CHANNELS.CHECK_SINGLE,
      { providerId: 'cursor', force: true },
    );
    expect(response.data).toEqual({
      available: true,
      authenticated: true,
      version: '2026.11.05-86047df',
    });
  });

  it.each([
    ['an installed', { id: 'cursor', installed: true }, true],
    ['a refused', { id: 'cursor', installed: false, unavailableReason: 'Grok agent host' }, false],
  ])('counts %s Cursor CLI toward hasAnyProvider like any provider', async (_l, row, hasAny) => {
    routeDaemon({
      'host.checkAuggie': { available: false },
      'host.toolAvailability': NO_TOOLS,
      'host.providerAuthStatus': authSweep(),
      'host.providerDiscovery': { providers: [row] },
    });
    const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
      PROVIDERS_CHANNELS.GET_AVAILABILITY,
    );
    expect(response.data?.hasAnyProvider).toBe(hasAny);
  });

  it.each([true, false, null])(
    'uses daemon discovery for DeepSeek Harness and preserves auth=%s',
    async (authenticated) => {
      routeDaemon({
        'host.providerDiscovery': {
          providers: [{ id: 'dsh', installed: true, cliVersion: '0.2.2-rc.5' }],
        },
        'host.providerAuthStatus': authOne('dsh', authenticated),
      });
      const response = await mockInvoke<Envelope<ProviderStatus>>(PROVIDERS_CHANNELS.CHECK_SINGLE, {
        providerId: 'dsh',
        force: true,
      });
      expect(response.data).toEqual({
        available: true,
        version: '0.2.2-rc.5',
        ...(authenticated === null ? {} : { authenticated }),
      });
      expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
    },
  );

  const UPLOAD_REASON =
    'This DeepSeek Harness version still uploads session logs with Intent’s overlay.';

  it.each([PROVIDERS_CHANNELS.CHECK_SINGLE, PROVIDERS_CHANNELS.GET_AVAILABILITY])(
    'surfaces a refused DeepSeek Harness as unsupported guidance through %s',
    async (channel) => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
        'host.providerDiscovery': {
          providers: [
            {
              id: 'dsh',
              installed: false,
              cliVersion: '0.3.0',
              unavailableReason: UPLOAD_REASON,
            },
          ],
        },
      });
      const response = await mockInvoke<
        Envelope<ProviderAvailabilityResult & { available: boolean }>
      >(
        channel,
        channel === PROVIDERS_CHANNELS.CHECK_SINGLE
          ? { providerId: 'dsh', force: true }
          : undefined,
      );
      const status =
        channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
          ? response.data?.providers.dsh
          : response.data;
      expect(status).toEqual({
        available: false,
        version: '0.3.0',
        unavailableReason: UPLOAD_REASON,
        warning: `DeepSeek Harness unsupported: ${UPLOAD_REASON}`,
      });
      if (channel === PROVIDERS_CHANNELS.GET_AVAILABILITY) {
        expect(response.data?.hasAnyProvider).toBe(false);
      }
    },
  );

  it.each(['cursor', 'dsh'])(
    'keeps a refused %s CLI as unsupported guidance on a member host single check',
    async (providerId) => {
      const { withHostPrincipal } = await import('../../../test/fixtures/principal-state');
      const ownerState = authority.state;
      authority.state = withHostPrincipal({}, 'member');
      try {
        routeDaemon({
          'host.providerDiscovery': {
            providers: [
              { id: providerId, installed: false, cliVersion: '9.9.9', unavailableReason: 'nope' },
            ],
          },
        });
        const response = await mockInvoke<Envelope<ProviderStatus>>(
          PROVIDERS_CHANNELS.CHECK_SINGLE,
          { providerId, force: true },
        );
        expect(response.data).toMatchObject({
          available: false,
          version: '9.9.9',
          unavailableReason: 'nope',
        });
        expect(response.data?.warning).toContain('nope');
      } finally {
        authority.state = ownerState;
      }
    },
  );

  beforeAll(async () => {
    const { withLegacyPrincipal } = await import('../../../test/fixtures/principal-state');
    authority.state = withLegacyPrincipal({});
    // Importing the seeder runs its `registerMockIpcHandler` side effects.
    await import('./provider-status-bridge-seeder');
  });

  afterEach(async () => {
    __resetProviderAuthStatusForTests();
    (await import('./provider-status-bridge-seeder')).__resetProviderStatusReadsForTests();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  describe('passive sweep', () => {
    /** Replies wait until released, the way network replies trail the requests that started them. */
    function routeHeld(responses: MethodResponses) {
      const gate = deferred<void>();
      routeDaemon(
        Object.fromEntries(
          Object.entries(responses).map(([method, entry]) => [
            method,
            (params: unknown) =>
              gate.promise.then(() =>
                typeof entry === 'function' ? (entry as (p: unknown) => unknown)(params) : entry,
              ),
          ]),
        ),
      );
      return gate;
    }
    const counts = () =>
      mockedRequest.mock.calls.reduce<Record<string, number>>((all, [method]) => {
        all[method] = (all[method] ?? 0) + 1;
        return all;
      }, {});
    const INSTALLED = {
      tools: {
        ...NO_TOOLS.tools,
        codex: { available: true },
        opencode: { available: true },
        'codex-acp': { available: true },
      },
    };
    const sweepResponses: MethodResponses = {
      'host.providerDiscovery': {
        providers: [{ id: 'claude-code', installed: true, resolvedPath: '/bin/claude' }],
      },
      'host.toolAvailability': INSTALLED,
      'host.checkAuggie': { available: true },
      'host.providerAuthStatus': authSweep({ codex: true, opencode: false }),
      'host.findBinary': (params: unknown) => ({
        available: Object.hasOwn(INSTALLED.tools, (params as { name: string }).name)
          ? INSTALLED.tools[(params as { name: keyof typeof INSTALLED.tools }).name].available
          : false,
      }),
    };

    it('shares one discovery, tool, Auggie and auth read across the whole sweep', async () => {
      const gate = routeHeld(sweepResponses);
      const singles = Object.values(PROVIDER_AVAILABILITY_KEY_TO_ID).map((providerId) =>
        mockInvoke<Envelope<ProviderStatus>>(PROVIDERS_CHANNELS.CHECK_SINGLE, {
          providerId,
          force: false,
        }),
      );
      const sweep = Promise.all([
        mockInvoke(PROVIDERS_CHANNELS.GET_AVAILABILITY),
        mockInvoke(PROVIDERS_CHANNELS.GET_PATHS),
        ...singles,
      ]);
      await vi.waitFor(() => expect(counts()['host.providerDiscovery']).toBe(1));
      gate.resolve();
      await sweep;

      expect(counts()).toEqual({
        'host.providerDiscovery': 1,
        'host.toolAvailability': 1,
        'host.checkAuggie': 1,
        'host.providerAuthStatus': 1,
      });
      const byId = Object.fromEntries(
        (await Promise.all(singles)).map((reply, index) => [
          Object.values(PROVIDER_AVAILABILITY_KEY_TO_ID)[index],
          reply.data,
        ]),
      );
      expect(byId.codex).toMatchObject({ available: true, authenticated: true });
      expect(byId.opencode).toMatchObject({ available: true, authenticated: false });
      expect(byId.auggie).toMatchObject({ available: true });
      expect(byId['claude-code']).toMatchObject({ available: true });
      expect(byId.pi).toMatchObject({ available: false });
    });

    it('forces only the auth probe when a passive check asks for it', async () => {
      routeDaemon(sweepResponses);
      const response = await mockInvoke<Envelope<ProviderStatus>>(PROVIDERS_CHANNELS.CHECK_SINGLE, {
        providerId: 'codex',
        force: false,
        forceAuth: true,
      });
      expect(response.data).toMatchObject({ available: true });
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'codex',
        force: true,
      });
      expect(counts()['host.findBinary']).toBeUndefined();
      expect(counts()['host.toolAvailability']).toBe(1);
    });

    it('reads grok through the same tool lookup on passive and forced checks', async () => {
      routeDaemon({
        ...sweepResponses,
        'host.toolAvailability': { tools: { ...NO_TOOLS.tools, grok: { available: true } } },
        'host.findBinary': { available: false },
        'host.providerAuthStatus': authSweep({ grok: true }),
      });
      for (const force of [false, true]) {
        const response = await mockInvoke<Envelope<ProviderStatus>>(
          PROVIDERS_CHANNELS.CHECK_SINGLE,
          { providerId: 'grok', force },
        );
        expect(response.data, `force=${force}`).toMatchObject({ available: true });
      }
      expect(counts()['host.findBinary']).toBeUndefined();
    });

    it('picks up a sign-in between passive sweeps within the auth cache window', async () => {
      let signedIn = false;
      routeDaemon({
        ...sweepResponses,
        'host.providerAuthStatus': (params: unknown) =>
          (params as { providerId?: string }).providerId
            ? authOne('codex', signedIn)
            : authSweep({ codex: signedIn }),
      });
      const check = (forceAuth?: boolean) =>
        mockInvoke<Envelope<ProviderStatus>>(PROVIDERS_CHANNELS.CHECK_SINGLE, {
          providerId: 'codex',
          force: false,
          ...(forceAuth ? { forceAuth } : {}),
        });
      expect((await check()).data).toMatchObject({ available: true, authenticated: false });
      signedIn = true;
      // The sweep marks an installed provider not known signed in as forceAuth.
      expect((await check(true)).data).toMatchObject({ available: true, authenticated: true });
    });

    describe.each([
      {
        provider: 'grok',
        method: 'host.toolAvailability',
        reply: (installed: boolean) => ({
          tools: { ...NO_TOOLS.tools, grok: { available: installed } },
        }),
      },
      {
        provider: 'auggie',
        method: 'host.checkAuggie',
        reply: (installed: boolean) => ({ available: installed }),
      },
    ])('$provider: passive, then forced, then passive', ({ provider, method, reply }) => {
      const check = (force: boolean) =>
        mockInvoke<Envelope<ProviderStatus>>(PROVIDERS_CHANNELS.CHECK_SINGLE, {
          providerId: provider,
          force,
        });
      const route = (answer: () => unknown) =>
        routeDaemon({
          ...sweepResponses,
          'host.providerAuthStatus': authSweep(),
          [method]: answer,
        });

      it('serves the forced result after the first read settled', async () => {
        let installed = false;
        route(() => reply(installed));
        expect((await check(false)).data?.available).toBe(false);
        installed = true;
        expect((await check(true)).data?.available).toBe(true);
        expect((await check(false)).data?.available).toBe(true);
      });

      it('serves the forced result while the first read is still in flight', async () => {
        const first = deferred<unknown>();
        let calls = 0;
        route(() => (++calls === 1 ? first.promise : reply(true)));
        const stale = check(false);
        await vi.waitFor(() => expect(calls).toBe(1));
        expect((await check(true)).data?.available).toBe(true);
        expect((await check(false)).data?.available).toBe(true);
        first.resolve(reply(false));
        await stale;
        expect((await check(false)).data?.available).toBe(true);
      });
    });

    it('lets a forced recheck read fresh while a passive read is in flight', async () => {
      const gate = routeHeld(sweepResponses);
      const passive = mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, {
        providerId: 'claude-code',
        force: false,
      });
      await vi.waitFor(() => expect(counts()['host.providerDiscovery']).toBe(1));
      const forced = mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, {
        providerId: 'claude-code',
        force: true,
      });
      await vi.waitFor(() => expect(counts()['host.providerDiscovery']).toBe(2));
      gate.resolve();
      await Promise.all([passive, forced]);
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'claude-code',
        force: true,
      });
    });
  });

  it('single-flights auth reads and refetches after auth events and reconnects', async () => {
    mockedRequest.mockResolvedValue(authSweep({ codex: true }));

    const [first, second] = await Promise.all([
      getProviderAuthVerdicts(),
      getProviderAuthVerdicts(),
    ]);
    expect(first.codex?.authenticated).toBe(true);
    expect(second).toEqual(first);
    await getProviderAuthVerdicts();
    expect(mockedRequest).toHaveBeenCalledTimes(1);

    providerLifecycle.notification?.({
      method: 'events.event',
      params: { event: { type: 'provider:auth-changed' } },
    });
    await getProviderAuthVerdicts();
    providerLifecycle.reconnected?.();
    await getProviderAuthVerdicts();

    expect(mockedRequest).toHaveBeenCalledTimes(3);
    expect(mockedRequest).toHaveBeenLastCalledWith('host.providerAuthStatus', {});
  });

  it('refreshes cached auth verdicts after the daemon-aligned TTL expires', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-05T12:00:00Z'));
    mockedRequest
      .mockResolvedValueOnce(authOne('codex', false))
      .mockResolvedValueOnce(authOne('codex', true));

    await expect(getProviderAuthVerdicts({ providerId: 'codex' })).resolves.toEqual({
      codex: { authenticated: false },
    });
    vi.advanceTimersByTime(59_999);
    await expect(getProviderAuthVerdicts({ providerId: 'codex' })).resolves.toEqual({
      codex: { authenticated: false },
    });
    vi.advanceTimersByTime(1);
    await expect(getProviderAuthVerdicts({ providerId: 'codex' })).resolves.toEqual({
      codex: { authenticated: true },
    });

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });

  it('preserves force on a refresh queued behind a passive auth read', async () => {
    let resolveCached!: (value: unknown) => void;
    mockedRequest
      .mockReturnValueOnce(new Promise((resolve) => (resolveCached = resolve)))
      .mockResolvedValueOnce(authOne('codex', true));

    const cachedRead = getProviderAuthVerdicts({ providerId: 'codex' });
    const freshRead = getProviderAuthVerdicts({ providerId: 'codex', force: true });
    resolveCached(authOne('codex', false));

    await expect(cachedRead).resolves.toEqual({ codex: { authenticated: false } });
    await expect(freshRead).resolves.toEqual({ codex: { authenticated: true } });
    expect(mockedRequest).toHaveBeenNthCalledWith(1, 'host.providerAuthStatus', {
      providerId: 'codex',
    });
    expect(mockedRequest).toHaveBeenNthCalledWith(2, 'host.providerAuthStatus', {
      providerId: 'codex',
      force: true,
    });
  });

  it('serves the newest verdict after two invalidations without concurrent reads', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    let activeReads = 0;
    let maxActiveReads = 0;
    const track = (promise: Promise<unknown>) => {
      activeReads += 1;
      maxActiveReads = Math.max(maxActiveReads, activeReads);
      return promise.finally(() => (activeReads -= 1));
    };
    mockedRequest
      .mockImplementationOnce(() => track(first.promise))
      .mockImplementationOnce(() => track(second.promise))
      .mockImplementationOnce(() => track(Promise.resolve(authOne('codex', true))));

    const initialRead = getProviderAuthVerdicts({ providerId: 'codex' });
    providerLifecycle.notification?.({
      method: 'events.event',
      params: { event: { type: 'provider:auth-changed' } },
    });
    const middleRead = getProviderAuthVerdicts({ providerId: 'codex' });
    first.resolve(authOne('codex', false));
    await vi.waitFor(() => expect(mockedRequest).toHaveBeenCalledTimes(2));
    providerLifecycle.notification?.({
      method: 'events.event',
      params: { event: { type: 'provider:auth-changed' } },
    });
    const newestRead = getProviderAuthVerdicts({ providerId: 'codex' });
    second.resolve(authOne('codex', false));

    await initialRead;
    await middleRead;
    await expect(newestRead).resolves.toEqual({ codex: { authenticated: true } });
    expect(maxActiveReads).toBe(1);
    expect(mockedRequest).toHaveBeenCalledTimes(3);
  });

  describe.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
    'Claude discovery through %s',
    (channel) => {
      const invoke = () =>
        mockInvoke<
          Envelope<ProviderAvailabilityResult & { available: boolean; authenticated?: boolean }> & {
            available: boolean;
          }
        >(channel, channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? 'claude-code' : undefined);

      it.each([
        {
          name: 'npx launch',
          row: { id: 'claude-code', installed: true, resolvedPath: '/bin/npx' },
          available: true,
        },
        {
          name: 'valid adapter override without npx',
          row: { id: 'claude-code', installed: true, resolvedPath: null },
          available: true,
        },
        { name: 'absent', row: { id: 'claude-code', installed: false }, available: false },
        {
          // No `claude` CLI and no bundled fallback: nothing can launch.
          name: 'npx launch without the claude CLI or a bundled copy',
          row: { id: 'claude-code', installed: true, resolvedPath: '/bin/npx', cliResolved: false },
          available: false,
        },
        {
          name: 'gated',
          row: { id: 'claude-code', installed: true, gatedOff: 'disabled' },
          available: false,
        },
        { name: 'missing row', row: undefined, available: false },
      ])(
        'uses the discovery verdict for $name without binary probes',
        async ({ row, available }) => {
          routeDaemon({
            'host.checkAuggie': { available: false },
            'host.toolAvailability': NO_TOOLS,
            'host.providerDiscovery': { providers: row ? [row] : [] },
            'host.providerAuthStatus': authOne('claude-code', true),
            'host.findBinary': { available: false },
          });
          const response = await invoke();
          expect(response.success).toBe(true);
          const status =
            channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
              ? response.data?.providers.claudeCode
              : response.data;
          expect(status?.available).toBe(available);
          expect(status).not.toHaveProperty('warning');
          expect(
            mockedRequest.mock.calls.filter(([method]) => method === 'host.providerDiscovery'),
          ).toEqual([['host.providerDiscovery', {}]]);
          expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
          if (channel === PROVIDERS_CHANNELS.GET_AVAILABILITY) {
            expect(response.data?.hasAnyProvider).toBe(available);
            expect(mockedRequest).toHaveBeenCalledWith('host.toolAvailability', {
              tools: [
                'codex',
                'cortex',
                'opencode',
                'pi',
                'droid',
                'grok',
                'unsloth',
                'codex-acp',
                'npx',
              ],
            });
          }
        },
      );

      it('preserves discovery failures', async () => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.findBinary': { available: true },
          'host.providerAuthStatus': authOne('claude-code', true),
          'host.providerDiscovery': () => {
            throw new Error('discovery transport down');
          },
        });
        await expect(invoke()).resolves.toEqual({
          success: false,
          error: 'discovery transport down',
          ...(channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? { providerId: 'claude-code' } : {}),
        });
        expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
      });
    },
  );

  describe.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
    'Claude runner guidance through %s',
    (channel) => {
      it.each([
        {
          name: 'confirmed missing runner',
          row: { id: 'claude-code', installed: false },
          npx: { resolvedPath: null, version: null, versionOk: false },
          warning: true,
        },
        {
          name: 'unknown runner',
          row: { id: 'claude-code', installed: false },
          npx: undefined,
          warning: false,
        },
        {
          name: 'valid override',
          row: { id: 'claude-code', installed: true },
          npx: { resolvedPath: null, version: null, versionOk: false },
          warning: false,
        },
        {
          name: 'gated provider',
          row: { id: 'claude-code', installed: false, gatedOff: 'disabled' },
          npx: { resolvedPath: null, version: null, versionOk: false },
          warning: false,
        },
        {
          name: 'missing provider',
          row: undefined,
          npx: { resolvedPath: null, version: null, versionOk: false },
          warning: false,
        },
      ])('uses discovery guidance for $name', async ({ row, npx, warning }) => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.providerDiscovery': { providers: row ? [row] : [], npx },
          'host.providerAuthStatus': authOne('claude-code', null),
        });
        const response = await mockInvoke<
          Envelope<ProviderAvailabilityResult & { warning?: string }>
        >(channel, channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? 'claude-code' : undefined);
        expect(response.success).toBe(true);
        const status =
          channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
            ? response.data?.providers.claudeCode
            : response.data;
        expect(status?.warning).toBe(warning ? CLAUDE_CODE_NPX_MISSING_WARNING : undefined);
        expect(mockedRequest).not.toHaveBeenCalledWith('host.findBinary', expect.anything());
      });
    },
  );

  it.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
    'preserves false and unknown Claude auth through %s',
    async (channel) => {
      for (const authenticated of [false, null]) {
        __resetProviderAuthStatusForTests();
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.providerDiscovery': { providers: [{ id: 'claude-code', installed: true }] },
          'host.providerAuthStatus': authOne('claude-code', authenticated),
        });
        const response = await mockInvoke<
          Envelope<ProviderAvailabilityResult & { available: boolean; authenticated?: boolean }>
        >(
          channel,
          channel === PROVIDERS_CHANNELS.CHECK_SINGLE
            ? { providerId: 'claude-code', force: false }
            : undefined,
        );
        const status =
          channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
            ? response.data?.providers.claudeCode
            : response.data;
        expect(status).toEqual(
          authenticated === false ? { available: true, authenticated: false } : { available: true },
        );
        // A passive check reads the all-provider sweep its aggregate also reads.
        expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {});
      }
    },
  );

  describe.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
    'Claude Code and Codex without an installed CLI through %s',
    (channel) => {
      const npxOk = { resolvedPath: '/usr/bin/npx', version: '10.9.0', versionOk: true };
      it.each([
        { id: 'claude-code', key: 'claudeCode', sweep: { 'claude-code': false } },
        { id: 'codex', key: 'codex', sweep: { codex: false } },
      ] as const)(
        '$id runs its bundled CLI through npx, signed out',
        async ({ id, key, sweep }) => {
          routeDaemon({
            'host.checkAuggie': { available: false },
            'host.toolAvailability': NO_TOOLS,
            'host.findBinary': { available: false },
            'host.providerDiscovery': {
              providers: [{ id, installed: true, cliResolved: false, hasNpxFallback: true }],
              npx: npxOk,
            },
            'host.providerAuthStatus':
              channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? authOne(id, false) : authSweep(sweep),
          });
          const response = await mockInvoke<Envelope<ProviderAvailabilityResult & ProviderStatus>>(
            channel,
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? id : undefined,
          );
          expect(response.success).toBe(true);
          const status =
            channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
              ? response.data?.providers[key]
              : response.data;
          expect(status).toMatchObject({ available: true, viaNpx: true, authenticated: false });
        },
      );

      it('keeps an installed Codex CLI, not npx', async () => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': {
            tools: { ...NO_TOOLS.tools, codex: { available: true }, npx: { available: true } },
          },
          'host.findBinary': { available: true },
          'host.providerDiscovery': {
            providers: [{ id: 'codex', installed: true, cliResolved: true }],
            npx: npxOk,
          },
          'host.providerAuthStatus':
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE
              ? authOne('codex', true)
              : authSweep({ codex: true }),
        });
        const response = await mockInvoke<Envelope<ProviderAvailabilityResult & ProviderStatus>>(
          channel,
          channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? 'codex' : undefined,
        );
        const status =
          channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
            ? response.data?.providers.codex
            : response.data;
        expect(status?.available).toBe(true);
        expect(status).not.toHaveProperty('viaNpx');
      });
    },
  );

  describe.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
    'OpenCode without an installed CLI through %s',
    (channel) => {
      const opencodeRow = { id: 'opencode', installed: false, hasNpxFallback: true };
      const npxOk = { resolvedPath: '/usr/bin/npx', version: '10.9.0', versionOk: true };
      const status = async () => {
        const response = await mockInvoke<Envelope<ProviderAvailabilityResult & ProviderStatus>>(
          channel,
          channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? 'opencode' : undefined,
        );
        expect(response.success).toBe(true);
        return channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
          ? { status: response.data?.providers.opencode, all: response.data }
          : { status: response.data, all: undefined };
      };

      it('runs from npx, with the daemon auth verdict', async () => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.findBinary': { available: false },
          'host.providerDiscovery': { providers: [opencodeRow], npx: npxOk },
          'host.providerAuthStatus':
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE
              ? authOne('opencode', true)
              : authSweep({ opencode: true }),
        });
        const { status: opencode, all } = await status();
        expect(opencode).toMatchObject({ available: true, viaNpx: true, authenticated: true });
        // Unsloth needs the real opencode binary, not npx.
        expect(all?.providers.unsloth?.available ?? false).toBe(false);
      });

      it.each([
        { name: 'npx is missing', npx: { resolvedPath: null, version: null, versionOk: false } },
        { name: 'npx is too old', npx: { ...npxOk, version: '6.14.0', versionOk: false } },
      ])('stays unavailable when $name', async ({ npx }) => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.findBinary': { available: false },
          'host.providerDiscovery': { providers: [opencodeRow], npx },
          'host.providerAuthStatus': authSweep(),
        });
        const { status: opencode } = await status();
        expect(opencode?.available).toBe(false);
        expect(opencode).not.toHaveProperty('viaNpx');
      });

      it.each([
        { id: 'grok', key: 'grok', sweep: { grok: false } },
        { id: 'auggie', key: 'auggie', sweep: { auggie: false } },
      ] as const)('runs $id from its npm package, signed out', async ({ id, key, sweep }) => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.findBinary': { available: false },
          'host.providerDiscovery': {
            providers: [{ id, installed: false, hasNpxFallback: true }],
            npx: npxOk,
          },
          'host.providerAuthStatus':
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? authOne(id, false) : authSweep(sweep),
        });
        const response = await mockInvoke<Envelope<ProviderAvailabilityResult & ProviderStatus>>(
          channel,
          channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? id : undefined,
        );
        const status =
          channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
            ? response.data?.providers[key]
            : response.data;
        expect(status).toMatchObject({ available: true, viaNpx: true, authenticated: false });
      });

      it('shows Log in for an npx provider until a sign-in is confirmed, except OpenCode', async () => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.findBinary': { available: false },
          'host.providerDiscovery': {
            providers: [opencodeRow, { id: 'grok', installed: false, hasNpxFallback: true }],
            npx: npxOk,
          },
          'host.providerAuthStatus': (params: unknown) => {
            const id = (params as { providerId?: string } | undefined)?.providerId;
            return id ? authOne(id, null) : authSweep();
          },
        });
        for (const [id, key, authenticated] of [
          ['grok', 'grok', false],
          ['opencode', 'opencode', undefined],
        ] as const) {
          const response = await mockInvoke<Envelope<ProviderAvailabilityResult & ProviderStatus>>(
            channel,
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? id : undefined,
          );
          const status =
            channel === PROVIDERS_CHANNELS.GET_AVAILABILITY
              ? response.data?.providers[key]
              : response.data;
          expect(status?.viaNpx).toBe(true);
          expect(status?.authenticated).toBe(authenticated);
        }
      });

      it('prefers an installed CLI over npx', async () => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': {
            tools: { ...NO_TOOLS.tools, opencode: { available: true } },
          },
          'host.findBinary': { available: true },
          'host.providerDiscovery': {
            providers: [{ ...opencodeRow, installed: true }],
            npx: npxOk,
          },
          'host.providerAuthStatus':
            channel === PROVIDERS_CHANNELS.CHECK_SINGLE
              ? authOne('opencode', true)
              : authSweep({ opencode: true }),
        });
        const { status: opencode } = await status();
        expect(opencode?.available).toBe(true);
        expect(opencode).not.toHaveProperty('viaNpx');
      });
    },
  );

  describe('providers:get-availability → host.checkAuggie + host.toolAvailability + host.providerAuthStatus', () => {
    it.each([PROVIDERS_CHANNELS.GET_AVAILABILITY, PROVIDERS_CHANNELS.CHECK_SINGLE])(
      'preserves an Antigravity discovery failure through %s',
      async (channel) => {
        routeDaemon({
          'host.checkAuggie': { available: false },
          'host.toolAvailability': NO_TOOLS,
          'host.providerAuthStatus': authSweep(),
          'host.providerDiscovery': () => {
            throw new Error('discovery transport down');
          },
        });
        const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
          channel,
          channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? { providerId: 'antigravity' } : undefined,
        );
        expect(response).toEqual({
          success: false,
          error: 'discovery transport down',
          ...(channel === PROVIDERS_CHANNELS.CHECK_SINGLE ? { providerId: 'antigravity' } : {}),
        });
        expect(mockedRequest).toHaveBeenCalledWith('host.providerDiscovery', {});
      },
    );

    it('treats a successful discovery without Antigravity as unavailable', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });
      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );
      expect(response.success).toBe(true);
      expect(response.data?.providers.antigravity?.available).toBe(false);
    });

    it('attaches discovered CLI versions to available providers only', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true },
        'host.toolAvailability': {
          tools: { ...NO_TOOLS.tools, codex: { available: true }, npx: { available: true } },
        },
        'host.providerAuthStatus': authSweep(),
        'host.providerDiscovery': {
          providers: [
            { id: 'auggie', installed: true, cliVersion: '0.35.0 (commit 9a7f3836)' },
            { id: 'codex', installed: true, cliVersion: 'codex-cli 0.165.0' },
            { id: 'claude-code', installed: true, cliVersion: '2.1.303 (Claude Code)' },
            { id: 'opencode', installed: true, cliVersion: '1.18.18' },
          ],
        },
      });
      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );
      const providers = response.data?.providers;
      expect(providers?.auggie?.version).toBe('0.35.0 (commit 9a7f3836)');
      expect(providers?.codex?.version).toBe('codex-cli 0.165.0');
      expect(providers?.claudeCode?.version).toBe('2.1.303 (Claude Code)');
      expect(providers?.opencode).not.toHaveProperty('version');
    });

    it('reports nothing installed honestly — no fake mock@example.com positives', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(mockedRequest).toHaveBeenCalledWith('host.checkAuggie');
      expect(mockedRequest).toHaveBeenCalledWith('host.toolAvailability', {
        tools: [
          'codex',
          'cortex',
          'opencode',
          'pi',
          'droid',
          'grok',
          'unsloth',
          'codex-acp',
          'npx',
        ],
      });
      // The auth sweep carries no providerId / force — the daemon's cache
      // is respected on the aggregate path.
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {});
      expect(response.success).toBe(true);
      expect(response.data?.hasAnyProvider).toBe(false);
      expect(response.data?.providers.auggie).toEqual({ available: false });
      expect(response.data?.providers.mock).toEqual({ available: false });
      // Env-var gated providers stay hidden (default-deny).
      expect(response.data?.hiddenProviders).toEqual(expect.arrayContaining(['mock']));
      expect(response.data?.hiddenProviders).not.toContain('cortex');
      // The FE never runs auth-check commands itself.
      expect(mockedRequest).not.toHaveBeenCalledWith('host.exec', expect.anything());
    });

    it("derives auggie auth from the daemon's providerAuthStatus sweep when installed", async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep({ auggie: true }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {});
      expect(mockedRequest).not.toHaveBeenCalledWith('host.exec', expect.anything());
      expect(response.data?.hasAnyProvider).toBe(true);
      expect(response.data?.providers.auggie).toEqual({ available: true, authenticated: true });
    });

    it('surfaces a logged-out auggie as authenticated:false (actionable, not fake-positive)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep({ auggie: false }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.auggie).toEqual({
        available: true,
        authenticated: false,
      });
    });

    it('propagates daemon RPC failures as an explicit failure (never a fabricated all-unavailable result)', async () => {
      mockedRequest.mockRejectedValue(new Error('transport down'));

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response).toEqual({ success: false, error: 'transport down' });
    });

    it('attaches per-provider verdicts from one sweep — claude-code in, codex out', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            claude: { available: true, path: '/usr/local/bin/claude' },
            'codex-acp': { available: true, path: '/usr/local/bin/codex-acp' },
            codex: { available: true, path: '/usr/local/bin/codex' },
            npx: { available: true, path: '/usr/local/bin/npx' },
          },
        },
        'host.providerDiscovery': { providers: [{ id: 'claude-code', installed: true }] },
        'host.providerAuthStatus': authSweep({ 'claude-code': true, codex: false }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {});
      expect(mockedRequest).not.toHaveBeenCalledWith('host.exec', expect.anything());
      expect(response.data?.providers.claudeCode).toEqual({
        available: true,
        authenticated: true,
      });
      expect(response.data?.providers.codex).toEqual({ available: true, authenticated: false });
    });

    it('attaches the identity line only to the provider that sent one (verdict `identity` field)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            claude: { available: true, path: '/usr/local/bin/claude' },
            'codex-acp': { available: true, path: '/usr/local/bin/codex-acp' },
            codex: { available: true, path: '/usr/local/bin/codex' },
            npx: { available: true, path: '/usr/local/bin/npx' },
          },
        },
        'host.providerDiscovery': { providers: [{ id: 'claude-code', installed: true }] },
        'host.providerAuthStatus': {
          providers: [
            {
              id: 'claude-code',
              authenticated: true,
              identity: { email: 'dev@example.com', orgName: "dev@example.com's Organization" },
            },
            { id: 'codex', authenticated: true },
          ],
        },
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      // The email-derived default org collapses to the bare email.
      expect(response.data?.providers.claudeCode).toEqual({
        available: true,
        authenticated: true,
        authDetails: 'dev@example.com',
      });
      // No identity on the wire (a daemon without the verdict `identity`
      // field, or a non-identity provider) →
      // exactly the pre-identity shape.
      expect(response.data?.providers.codex).toStrictEqual({
        available: true,
        authenticated: true,
      });
    });

    it('attaches droid / grok / pi verdicts (previously unprobed FE-side)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            pi: { available: true, path: '/usr/local/bin/pi' },
            droid: { available: true, path: '/usr/local/bin/droid' },
            grok: { available: true, path: '/usr/local/bin/grok' },
          },
        },
        'host.providerAuthStatus': authSweep({ pi: true, droid: false, grok: null }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.pi).toEqual({ available: true, authenticated: true });
      expect(response.data?.providers.droid).toEqual({ available: true, authenticated: false });
      // Wire `null` = unknown → no authenticated field (no indicator).
      expect(response.data?.providers.grok).toEqual({ available: true });
    });

    it('keys unsloth availability off both opencode AND the unsloth CLI (available ⇒ authenticated)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            opencode: { available: true, path: '/usr/local/bin/opencode' },
            unsloth: { available: true, path: '/usr/local/bin/unsloth' },
          },
        },
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      // Local-only provider: no login surface, so available ⇒ authenticated.
      expect(response.data?.providers.unsloth).toEqual({
        available: true,
        authenticated: true,
      });
      // opencode itself keeps its own (unknown) auth verdict.
      expect(response.data?.providers.opencode).toEqual({ available: true });
    });

    it('reports unsloth unavailable when opencode is present but the unsloth CLI is missing', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            opencode: { available: true, path: '/usr/local/bin/opencode' },
          },
        },
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.unsloth).toEqual({ available: false });
      expect(response.data?.providers.opencode).toEqual({ available: true });
    });

    it('reports unsloth unavailable when the unsloth CLI is present but opencode is missing', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            unsloth: { available: true, path: '/usr/local/bin/unsloth' },
          },
        },
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.unsloth).toEqual({ available: false });
    });

    it('does not attach verdicts to unavailable providers', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep({ codex: true }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.codex).toEqual({ available: false });
    });

    it('degrades auth to unknown when only the providerAuthStatus RPC fails', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': () => {
          throw new Error('transport down');
        },
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.success).toBe(true);
      expect(response.data?.providers.auggie).toEqual({ available: true });
    });

    it('reports codex available on the real CLI alone (no local adapter needed)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            codex: { available: true, path: '/usr/local/bin/codex' },
            npx: { available: true, path: '/usr/local/bin/npx' },
          },
        },
        'host.providerAuthStatus': authSweep({ codex: true }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      // npx can run the pinned codex-acp fallback — no warning.
      expect(response.data?.providers.codex).toEqual({
        available: true,
        authenticated: true,
      });
    });

    it('warns when the codex CLI is installed but neither codex-acp nor npx can run the adapter', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            codex: { available: true, path: '/usr/local/bin/codex' },
          },
        },
        'host.providerAuthStatus': authSweep({ codex: true }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.codex).toEqual({
        available: true,
        authenticated: true,
        warning: CODEX_ADAPTER_MISSING_WARNING,
      });
    });

    it('does not warn on codex when a local codex-acp is present even without npx', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            codex: { available: true, path: '/usr/local/bin/codex' },
            'codex-acp': { available: true, path: '/usr/local/bin/codex-acp' },
          },
        },
        'host.providerAuthStatus': authSweep({ codex: true }),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      // A local adapter alone suppresses the warning — npx is only the fallback.
      expect(response.data?.providers.codex).toEqual({
        available: true,
        authenticated: true,
      });
    });

    it('keeps codex unavailable when only the codex-acp adapter is installed (CLI missing)', async () => {
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': {
          tools: {
            ...NO_TOOLS.tools,
            'codex-acp': { available: true, path: '/usr/local/bin/codex-acp' },
          },
        },
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(response.data?.providers.codex).toEqual({ available: false });
      expect(response.data?.hasAnyProvider).toBe(false);
      // The FE never runs auth-check commands itself.
      expect(mockedRequest).not.toHaveBeenCalledWith('host.exec', expect.anything());
    });
  });

  describe('providers:check-single → host.checkAuggie / host.findBinary + host.providerAuthStatus', () => {
    it('rechecks auggie (string arg) with a forced single-provider auth verdict', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.providerAuthStatus': authOne('auggie', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'auggie');

      // Single rechecks follow "Login" / "Check again" clicks — force
      // bypasses the daemon's auth cache.
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'auggie',
        force: true,
      });
      expect(response).toEqual({
        success: true,
        providerId: 'auggie',
        data: { available: true, authenticated: true },
      });
    });

    it('rides the daemon auth cache when the request carries force:false', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.providerAuthStatus': authOne('auggie', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, {
        providerId: 'auggie',
        force: false,
      });

      // Passive bulk loads read the daemon's cached all-provider sweep (shared
      // with the aggregate read) instead of re-probing every CLI.
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {});
      expect(response).toEqual({
        success: true,
        providerId: 'auggie',
        data: { available: true, authenticated: true },
      });
    });

    it('pipes the verdict `identity` object into authDetails on the single recheck', async () => {
      routeDaemon({
        'host.findBinary': (params) => {
          const { name } = params as { name: string };
          if (name === 'claude') return { available: true, path: '/usr/local/bin/claude' };
          if (name === 'npx') return { available: true, path: '/usr/local/bin/npx' };
          return { available: false };
        },
        'host.providerDiscovery': { providers: [{ id: 'claude-code', installed: true }] },
        'host.providerAuthStatus': {
          providers: [
            {
              id: 'claude-code',
              authenticated: true,
              identity: {
                email: 'dev@example.com',
                orgName: 'Example Org',
                subscriptionType: 'max',
              },
            },
          ],
        },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'claude-code');

      expect(response).toEqual({
        success: true,
        providerId: 'claude-code',
        data: {
          available: true,
          authenticated: true,
          authDetails: 'dev@example.com · Example Org',
        },
      });
    });

    it('rechecks codex against the real CLI — warning when neither codex-acp nor npx resolves', async () => {
      routeDaemon({
        'host.findBinary': (params) => {
          const { name } = params as { name: string };
          return name === 'codex'
            ? { available: true, path: '/usr/local/bin/codex' }
            : { available: false };
        },
        'host.providerAuthStatus': authOne('codex', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'codex');

      expect(toolLookups()).toContain('codex');
      expect(toolLookups()).toContain('codex-acp');
      expect(toolLookups()).toContain('npx');
      // Auth comes from the daemon's forced single-provider verdict.
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'codex',
        force: true,
      });
      expect(response).toEqual({
        success: true,
        providerId: 'codex',
        data: {
          available: true,
          authenticated: true,
          hasNpxFallback: true,
          warning: CODEX_ADAPTER_MISSING_WARNING,
        },
      });
    });

    it('rechecks codex without a warning when npx can run the pinned adapter fallback', async () => {
      routeDaemon({
        'host.findBinary': (params) => {
          const { name } = params as { name: string };
          if (name === 'codex') return { available: true, path: '/usr/local/bin/codex' };
          if (name === 'npx') return { available: true, path: '/usr/local/bin/npx' };
          return { available: false };
        },
        'host.providerAuthStatus': authOne('codex', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'codex');

      expect(response).toEqual({
        success: true,
        providerId: 'codex',
        data: { available: true, authenticated: true, hasNpxFallback: true },
      });
    });

    it('rechecks codex without a warning when a local codex-acp is present even without npx', async () => {
      routeDaemon({
        'host.findBinary': (params) => {
          const { name } = params as { name: string };
          if (name === 'codex') return { available: true, path: '/usr/local/bin/codex' };
          if (name === 'codex-acp') return { available: true, path: '/usr/local/bin/codex-acp' };
          return { available: false };
        },
        'host.providerAuthStatus': authOne('codex', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'codex');

      // A local adapter alone suppresses the warning — npx is only the fallback.
      expect(response).toEqual({
        success: true,
        providerId: 'codex',
        data: { available: true, authenticated: true, hasNpxFallback: true },
      });
    });

    it('does not warn on codex when the adapter lookups are unknown (not confirmed absence)', async () => {
      routeDaemon({
        'host.toolAvailability': {
          tools: { codex: { available: true, path: '/usr/local/bin/codex' } },
        },
        'host.providerAuthStatus': authOne('codex', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'codex');

      expect(response).toEqual({
        success: true,
        providerId: 'codex',
        data: { available: true, authenticated: true, hasNpxFallback: true },
      });
    });

    it('reports codex unavailable when the real CLI is missing even if codex-acp is installed', async () => {
      routeDaemon({
        'host.findBinary': (params) => {
          const { name } = params as { name: string };
          return name === 'codex-acp'
            ? { available: true, path: '/usr/local/bin/codex-acp' }
            : { available: false };
        },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'codex');

      expect(toolLookups()).toContain('codex');
      expect(response).toEqual({
        success: true,
        providerId: 'codex',
        data: { available: false, hasNpxFallback: true },
      });
      // No auth verdict is fetched for an uninstalled CLI.
      expect(mockedRequest).not.toHaveBeenCalledWith('host.providerAuthStatus', expect.anything());
    });

    it('rechecks pi with a forced auth verdict (daemon owns the probe)', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/pi' },
        'host.providerAuthStatus': authOne('pi', true),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'pi');

      expect(toolLookups()).toContain('pi');
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'pi',
        force: true,
      });
      expect(response).toEqual({
        success: true,
        providerId: 'pi',
        data: { available: true, authenticated: true },
      });
    });

    it('rechecks droid with the daemon verdict — logged-out surfaces as false', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/droid' },
        'host.providerAuthStatus': authOne('droid', false),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'droid');

      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'droid',
        force: true,
      });
      expect(response).toEqual({
        success: true,
        providerId: 'droid',
        data: { available: true, authenticated: false },
      });
    });

    it('rechecks unsloth off both opencode AND the unsloth CLI — local-only, so available ⇒ authenticated', async () => {
      routeDaemon({
        'host.findBinary': (params: unknown) => {
          const name = (params as { name?: string }).name;
          return name === 'opencode' || name === 'unsloth'
            ? { available: true, path: `/usr/local/bin/${name}` }
            : { available: false };
        },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'unsloth');

      expect(toolLookups()).toContain('opencode');
      expect(toolLookups()).toContain('unsloth');
      expect(mockedRequest).not.toHaveBeenCalledWith('host.providerAuthStatus', expect.anything());
      expect(response).toEqual({
        success: true,
        providerId: 'unsloth',
        data: { available: true, authenticated: true },
      });
    });

    it('rechecks unsloth as unavailable when opencode is missing', async () => {
      routeDaemon({
        'host.findBinary': (params: unknown) =>
          (params as { name?: string }).name === 'unsloth'
            ? { available: true, path: '/usr/local/bin/unsloth' }
            : { available: false },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'unsloth');

      expect(response).toEqual({
        success: true,
        providerId: 'unsloth',
        data: { available: false },
      });
    });

    it('rechecks unsloth as unavailable when the unsloth CLI is missing', async () => {
      routeDaemon({
        'host.findBinary': (params: unknown) =>
          (params as { name?: string }).name === 'opencode'
            ? { available: true, path: '/usr/local/bin/opencode' }
            : { available: false },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'unsloth');

      expect(response).toEqual({
        success: true,
        providerId: 'unsloth',
        data: { available: false },
      });
    });

    it('folds a wire null verdict to no authenticated field (unknown, no indicator)', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/grok' },
        'host.providerAuthStatus': authOne('grok', null),
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'grok');

      expect(response).toEqual({
        success: true,
        providerId: 'grok',
        data: { available: true },
      });
    });

    it('resolves cortex presence via host.findBinary without an auth probe (ungated)', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/cortex' },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'cortex');

      expect(toolLookups()).toContain('cortex');
      expect(mockedRequest).not.toHaveBeenCalledWith('host.providerAuthStatus', expect.anything());
      expect(response).toEqual({
        success: true,
        providerId: 'cortex',
        data: { available: true },
      });
    });

    it('degrades auth to unknown when the providerAuthStatus RPC fails', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/opencode' },
        'host.providerAuthStatus': () => {
          throw new Error('transport down');
        },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'opencode');

      expect(response).toEqual({
        success: true,
        providerId: 'opencode',
        data: { available: true },
      });
    });

    it.each([
      [true, { available: true, version: '1.18.18' }],
      [false, { available: false }],
    ])(
      'reports the discovered CLI version only for an available provider (available=%s)',
      async (available, data) => {
        routeDaemon({
          'host.findBinary': { available, path: '/usr/local/bin/opencode' },
          'host.providerAuthStatus': () => {
            throw new Error('transport down');
          },
          'host.providerDiscovery': {
            providers: [{ id: 'opencode', installed: true, cliVersion: '1.18.18' }],
          },
        });

        const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'opencode');

        expect(response).toEqual({ success: true, providerId: 'opencode', data });
      },
    );

    it('keeps the status when discovery fails while reading the version', async () => {
      routeDaemon({
        'host.findBinary': { available: true, path: '/usr/local/bin/opencode' },
        'host.providerAuthStatus': authOne('opencode', true),
        'host.providerDiscovery': () => {
          throw new Error('transport down');
        },
      });

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'opencode');

      expect(response).toEqual({
        success: true,
        providerId: 'opencode',
        data: { available: true, authenticated: true },
      });
    });

    it('rejects unknown providers without touching the daemon', async () => {
      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'not-a-provider');

      expect(response).toEqual({
        success: false,
        providerId: 'not-a-provider',
        error: 'Unknown provider: not-a-provider',
      });
      expect(mockedRequest).not.toHaveBeenCalled();
    });
  });

  describe('mock provider → window.electronAPI.invoke (main-side env gating)', () => {
    const originalElectronAPI = (window as any).electronAPI;
    const MOCK_VERDICT = { available: true, authenticated: true };
    /** Main's `providers:check-single` envelope for the mock provider. */
    const MOCK_ENVELOPE = { success: true, providerId: 'mock', data: MOCK_VERDICT };

    afterEach(() => {
      (window as any).electronAPI = originalElectronAPI;
    });

    function bridgeWith(response: unknown, versions?: { electron: string }) {
      const invokeSpy = vi.fn(async () => response);
      (window as any).electronAPI = {
        ...(originalElectronAPI || {}),
        invoke: invokeSpy,
        ...(versions ? { versions } : {}),
      };
      return invokeSpy;
    }

    it('forwards providers:check-single(mock) to the preload bridge when present', async () => {
      const invokeSpy = bridgeWith(MOCK_ENVELOPE);

      const response = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');

      expect(invokeSpy).toHaveBeenCalledTimes(1);
      expect(invokeSpy).toHaveBeenCalledWith(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      expect(response).toEqual({ success: true, providerId: 'mock', data: MOCK_VERDICT });
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('surfaces the bridged mock verdict in providers:get-availability and counts it', async () => {
      const invokeSpy = bridgeWith(MOCK_ENVELOPE);
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const response = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(invokeSpy).toHaveBeenCalledWith(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      expect(response.success).toBe(true);
      expect(response.data?.providers.mock).toEqual(MOCK_VERDICT);
      expect(response.data?.hasAnyProvider).toBe(true);
      // Main's gate is open when it reports mock available — mirror main and
      // stop listing mock as hidden.
      expect(response.data?.hiddenProviders).not.toContain('mock');
    });

    it('keeps main default-deny verdicts as-is (bridge present, env gate closed)', async () => {
      const denied = { available: false, error: 'Mock provider requires TESTING=true' };
      bridgeWith({ success: true, providerId: 'mock', data: denied });

      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const single = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      const aggregate = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(single).toEqual({ success: true, providerId: 'mock', data: denied });
      expect(aggregate.data?.providers.mock).toEqual(denied);
      expect(aggregate.data?.hiddenProviders).toEqual(expect.arrayContaining(['mock']));
    });

    it('does not forward to the dev/CT browser-mock bridge (sentinel electron version)', async () => {
      // Both the dev browser mock and the CT host bridge carry the sentinel;
      // the CT bridge routes `invoke` back into this mock router (recursion)
      // and the dev mock's private router never reaches main either way.
      const invokeSpy = bridgeWith(MOCK_ENVELOPE, { electron: '0.0.0-browser' });
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const single = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      const aggregate = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(invokeSpy).not.toHaveBeenCalled();
      expect(single).toEqual({ success: true, providerId: 'mock', data: { available: false } });
      expect(aggregate.data?.providers.mock).toEqual({ available: false });
      expect(aggregate.data?.hasAnyProvider).toBe(false);
    });

    it('treats a rejected bridge invoke as unavailable without failing the aggregate', async () => {
      const invokeSpy = vi.fn(async () => {
        throw new Error('bridge down');
      });
      (window as any).electronAPI = { ...(originalElectronAPI || {}), invoke: invokeSpy };
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const single = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      const aggregate = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(invokeSpy).toHaveBeenCalled();
      expect(single).toEqual({ success: true, providerId: 'mock', data: { available: false } });
      expect(aggregate.success).toBe(true);
      expect(aggregate.data?.providers.mock).toEqual({ available: false });
      expect(aggregate.data?.providers.auggie.available).toBe(true);
      expect(aggregate.data?.hasAnyProvider).toBe(true);
    });

    it.each([
      ['a { success: false } envelope', { success: false, providerId: 'mock', error: 'boom' }],
      ['a missing envelope', undefined],
    ])('denies mock on %s and keeps mock hidden', async (_label, envelope) => {
      bridgeWith(envelope);
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const single = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      const aggregate = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(single).toEqual({ success: true, providerId: 'mock', data: { available: false } });
      expect(aggregate.success).toBe(true);
      expect(aggregate.data?.providers.mock).toEqual({ available: false });
      expect(aggregate.data?.providers.auggie.available).toBe(true);
      expect(aggregate.data?.hiddenProviders).toEqual(expect.arrayContaining(['mock']));
    });

    it('reports mock unavailable without a preload bridge (web build)', async () => {
      (window as any).electronAPI = undefined;
      routeDaemon({
        'host.checkAuggie': { available: false },
        'host.toolAvailability': NO_TOOLS,
        'host.providerAuthStatus': authSweep(),
      });

      const single = await mockInvoke(PROVIDERS_CHANNELS.CHECK_SINGLE, 'mock');
      const aggregate = await mockInvoke<Envelope<ProviderAvailabilityResult>>(
        PROVIDERS_CHANNELS.GET_AVAILABILITY,
      );

      expect(single).toEqual({ success: true, providerId: 'mock', data: { available: false } });
      expect(aggregate.data?.providers.mock).toEqual({ available: false });
      expect(aggregate.data?.hasAnyProvider).toBe(false);
    });
  });

  describe('providers:get-paths → host.providerDiscovery', () => {
    it("maps every provider's resolvedPath plus the unsloth secondary path", async () => {
      // PROTOCOL §5.14 host.providerDiscovery-shaped snapshot: all providers,
      // dual-binary unsloth carries secondaryCommand/secondaryResolved(+Path).
      routeDaemon({
        'host.providerDiscovery': {
          providers: [
            {
              id: 'auggie',
              displayName: 'Auggie',
              command: 'auggie',
              installed: true,
              resolvedPath: '/usr/local/bin/auggie',
              hasNpxFallback: false,
              npxOnly: false,
            },
            {
              id: 'claude-code',
              displayName: 'Claude Code',
              command: 'npx',
              installed: true,
              resolvedPath: '/usr/local/bin/npx',
              hasNpxFallback: false,
              npxOnly: true,
              npxPackage: '@agentclientprotocol/claude-agent-acp@1.2.3',
            },
            {
              id: 'pi',
              displayName: 'Pi',
              command: 'npx',
              installed: true,
              resolvedPath: '/usr/local/bin/npx',
              hasNpxFallback: false,
              npxOnly: true,
              npxPackage: 'pi-acp@0.0.33',
            },
            {
              id: 'grok',
              displayName: 'Grok',
              command: 'grok',
              installed: true,
              resolvedPath: '/home/user/.grok/bin/grok',
              hasNpxFallback: false,
              npxOnly: false,
            },
            {
              id: 'unsloth',
              displayName: 'Unsloth',
              command: 'opencode',
              installed: true,
              resolvedPath: '/home/user/.opencode/bin/opencode',
              hasNpxFallback: false,
              npxOnly: false,
              secondaryCommand: 'unsloth',
              secondaryResolved: true,
              secondaryResolvedPath: '/usr/local/bin/unsloth',
            },
            {
              id: 'codex',
              displayName: 'Codex',
              command: 'codex',
              installed: false,
              hasNpxFallback: true,
              npxOnly: false,
            },
          ],
          npx: { resolvedPath: '/usr/local/bin/npx', version: '10.2.4', versionOk: true },
        },
      });

      const response = await mockInvoke<
        Envelope<{
          paths: Record<string, string | null>;
          secondaryPaths: Record<string, string | null>;
          npx?: { resolvedPath: string | null; version: string | null; versionOk: boolean };
        }>
      >(PROVIDERS_CHANNELS.GET_PATHS);

      expect(mockedRequest).toHaveBeenCalledWith('host.providerDiscovery', {});
      expect(response).toEqual({
        success: true,
        data: {
          paths: {
            auggie: '/usr/local/bin/auggie',
            'claude-code': '/usr/local/bin/npx',
            pi: '/usr/local/bin/npx',
            grok: '/home/user/.grok/bin/grok',
            unsloth: '/home/user/.opencode/bin/opencode',
            codex: null,
          },
          secondaryPaths: { unsloth: '/usr/local/bin/unsloth' },
          // Only npx-only providers whose path override the daemon honors
          // carry their pinned package spec (their path is npx, not the
          // adapter); pi stays pinned-npx-only and is excluded.
          npxPackages: { 'claude-code': '@agentclientprotocol/claude-agent-acp@1.2.3' },
          // npx rides the same discovery round-trip so the onboarding bulk
          // check can read it without the aggregated auth sweep.
          npx: { resolvedPath: '/usr/local/bin/npx', version: '10.2.4', versionOk: true },
        },
      });
    });

    it('keys an unresolved dual-binary secondary as null (secondaryResolvedPath omitted)', async () => {
      routeDaemon({
        'host.providerDiscovery': {
          providers: [
            {
              id: 'unsloth',
              displayName: 'Unsloth',
              command: 'opencode',
              installed: false,
              resolvedPath: '/home/user/.opencode/bin/opencode',
              hasNpxFallback: false,
              npxOnly: false,
              secondaryCommand: 'unsloth',
              secondaryResolved: false,
            },
          ],
          npx: { resolvedPath: null, version: null, versionOk: false },
        },
      });

      const response = await mockInvoke<
        Envelope<{
          paths: Record<string, string | null>;
          secondaryPaths: Record<string, string | null>;
          npx?: { resolvedPath: string | null; version: string | null; versionOk: boolean };
        }>
      >(PROVIDERS_CHANNELS.GET_PATHS);

      expect(response).toEqual({
        success: true,
        data: {
          paths: { unsloth: '/home/user/.opencode/bin/opencode' },
          secondaryPaths: { unsloth: null },
          npxPackages: {},
          npx: { resolvedPath: null, version: null, versionOk: false },
        },
      });
    });

    it('degrades to empty maps instead of failing the read when the RPC fails', async () => {
      mockedRequest.mockRejectedValue(new Error('transport down'));

      const response = await mockInvoke(PROVIDERS_CHANNELS.GET_PATHS);

      expect(response).toEqual({
        success: true,
        data: { paths: {}, secondaryPaths: {}, npxPackages: {} },
      });
    });
  });

  describe('auggie:install / auggie:authenticate → manual guidance + daemon auth verdict', () => {
    it('returns the manual npm install instructions (no fabricated install flow)', async () => {
      const response = await mockInvoke<Envelope<{ instructions?: string[]; command?: string }>>(
        AUGGIE_CHANNELS.INSTALL,
      );
      expect(response.success).toBe(true);
      expect(response.data?.instructions?.[0]).toContain('Install the Auggie CLI');
      expect(response.data?.command).toBe('npm install -g @augmentcode/auggie');
      expect(mockedRequest).not.toHaveBeenCalled();
    });

    it('resolves authenticated:true when the daemon verdict passes', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.providerAuthStatus': authOne('auggie', true),
      });
      const response = await mockInvoke<Envelope<{ authenticated?: boolean }>>(
        AUGGIE_CHANNELS.AUTHENTICATE,
        { action: 'start' },
      );
      expect(response).toEqual({ success: true, data: { authenticated: true } });
      expect(mockedRequest).toHaveBeenCalledWith('host.providerAuthStatus', {
        providerId: 'auggie',
        force: true,
      });
    });

    it('returns `auggie login` instructions when installed but logged out', async () => {
      routeDaemon({
        'host.checkAuggie': { available: true, path: '/usr/local/bin/auggie' },
        'host.providerAuthStatus': authOne('auggie', false),
      });
      const response = await mockInvoke<
        Envelope<{ instructions?: string[]; command?: string; authenticated?: boolean }>
      >(AUGGIE_CHANNELS.AUTHENTICATE, { action: 'start' });
      expect(response.success).toBe(true);
      expect(response.data?.authenticated).toBeUndefined();
      expect(response.data?.command).toBe('auggie login');
    });

    it('points at the install step when the CLI is missing entirely', async () => {
      routeDaemon({ 'host.checkAuggie': { available: false } });
      const response = await mockInvoke<Envelope<{ instructions?: string[]; command?: string }>>(
        AUGGIE_CHANNELS.AUTHENTICATE,
        { action: 'start' },
      );
      expect(response.success).toBe(true);
      expect(response.data?.instructions?.[0]).toContain('not installed');
      expect(response.data?.command).toBe('npm install -g @augmentcode/auggie');
    });

    it('folds a checkAuggie RPC failure into a failure envelope (renders as guidance)', async () => {
      routeDaemon({
        'host.checkAuggie': () => {
          throw new Error('transport down');
        },
      });
      const response = await mockInvoke<Envelope<never>>(AUGGIE_CHANNELS.AUTHENTICATE, {
        action: 'start',
      });
      expect(response).toEqual({ success: false, error: 'transport down' });
    });
  });
});
