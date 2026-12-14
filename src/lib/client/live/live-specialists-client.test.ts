/**
 * Wire-contract tests for the live specialists domain (PROTOCOL §5.11).
 *
 * Regression: the specialists dropdown was stubbed to the mock client, so the
 * daemon's merged `specialist.list` view (bundled Coordinator + user/project
 * files) never reached the store. Asserts (a) the exact JSON-RPC request the
 * client emits and (b) PROTOCOL-shaped responses surface verbatim.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

// FAKE transport only: the backend bridge is mocked so no request ever
// reaches the user's real daemon.
vi.mock('./backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    backendSubscribe: vi.fn(() => Promise.resolve({ subscriptionId: 'sub-1' })),
    backendUnsubscribe: vi.fn(() => Promise.resolve()),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
  }),
);

import {
  backendRequest,
  backendSubscribe,
  backendUnsubscribe,
  onBackendNotification,
  onBackendReconnected,
} from './backend-transport';
import { LiveSpecialistsClient } from './live-specialists-client';
import type { SpecialistDef, SpecialistsClient } from '../app-client';

const mockedRequest = vi.mocked(backendRequest);
const mockedSubscribe = vi.mocked(backendSubscribe);
const mockedUnsubscribe = vi.mocked(backendUnsubscribe);
const mockedOnNotification = vi.mocked(onBackendNotification);
const mockedOnReconnected = vi.mocked(onBackendReconnected);

/** Callback shape `onBackendNotification` registers (BackendNotification sink). */
type NotificationCallback = Parameters<typeof onBackendNotification>[0];

/** PROTOCOL §5.11 resolved view: a bundled def (no path) + a user-tier file. */
const COORDINATOR_DEF: SpecialistDef = {
  id: 'spec-writer',
  name: 'Coordinator',
  description: 'Plans work, breaks down tasks, coordinates sub-agents',
  resolvedModel: 'opus4.7',
  resolvedProvider: 'auggie',
  prompt: 'You plan, delegate, and verify.',
  behaviorPrompt: 'You plan, delegate, and verify.',
  source: 'bundled',
  isCustomized: false,
};
const USER_DEF: SpecialistDef = {
  id: 'reviewer',
  name: 'Reviewer',
  description: 'Reviews diffs',
  model: 'opus4.5',
  prompt: 'You review code changes…',
  behaviorPrompt: 'You review code changes…',
  source: 'user',
  isCustomized: true,
  path: '/home/u/.intent/specialists/reviewer.md',
};

describe('LiveSpecialistsClient (fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('list forwards specialist.list (global — no workspaceId) and returns the defs verbatim', async () => {
    mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, USER_DEF] });
    const client = new LiveSpecialistsClient();

    const defs = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('specialist.list', { limit: 500 });
    expect(defs).toEqual([COORDINATOR_DEF, USER_DEF]);
  });

  it('listCatalog follows nextToken and keeps the first page diagnostics', async () => {
    const diagnostics = [
      {
        path: '/home/u/.claude/agents/bad.md',
        source: 'user' as const,
        code: 'invalid' as const,
        message: 'bad',
      },
    ];
    mockedRequest
      .mockResolvedValueOnce({
        specialists: [COORDINATOR_DEF],
        importDiagnostics: diagnostics,
        nextToken: 'page-2',
      })
      .mockResolvedValueOnce({ specialists: [USER_DEF], nextToken: null });
    const client = new LiveSpecialistsClient();

    const catalog = await client.listCatalog('codex');

    expect(mockedRequest.mock.calls).toEqual([
      ['specialist.list', { provider: 'codex', limit: 500 }],
      ['specialist.list', { provider: 'codex', limit: 500, nextToken: 'page-2' }],
    ]);
    expect(catalog).toEqual({
      specialists: [COORDINATOR_DEF, USER_DEF],
      importDiagnostics: diagnostics,
    });
  });

  it('listCatalog keeps the first copy of a row repeated across pages', async () => {
    mockedRequest
      .mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, USER_DEF], nextToken: 'page-2' })
      .mockResolvedValueOnce({
        specialists: [{ ...USER_DEF, description: 'repeated' }],
        nextToken: null,
      });
    const client = new LiveSpecialistsClient();

    const defs = await client.list();

    expect(defs).toEqual([COORDINATOR_DEF, USER_DEF]);
  });

  it('listCatalog re-reads an omitted prompt with specialist.get', async () => {
    const omitted: SpecialistDef = {
      ...USER_DEF,
      prompt: undefined,
      behaviorPrompt: undefined,
      behaviorPromptOmitted: true,
      behaviorPromptBytes: 600_000,
    };
    mockedRequest
      .mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, omitted], nextToken: null })
      .mockResolvedValueOnce({ specialist: USER_DEF });
    const client = new LiveSpecialistsClient();

    const defs = await client.list('codex');

    expect(mockedRequest.mock.calls[1]).toEqual([
      'specialist.get',
      { id: USER_DEF.id, provider: 'codex' },
    ]);
    expect(defs[1].behaviorPrompt).toBe(USER_DEF.behaviorPrompt);
    expect(defs[1].behaviorPromptOmitted).toBeUndefined();
  });

  it.each([
    ['the read fails', () => Promise.reject(new Error('down'))],
    [
      'the read is cut too',
      () => Promise.resolve({ specialist: { ...USER_DEF, behaviorPromptOmitted: true } }),
    ],
    [
      'another tier answers',
      () => Promise.resolve({ specialist: { ...USER_DEF, source: 'bundled' } }),
    ],
  ])('listCatalog keeps the omitted marker when %s', async (_label, getReply) => {
    const omitted: SpecialistDef = {
      ...USER_DEF,
      prompt: undefined,
      behaviorPrompt: undefined,
      behaviorPromptOmitted: true,
    };
    mockedRequest
      .mockResolvedValueOnce({ specialists: [omitted], nextToken: null })
      .mockImplementationOnce(getReply as never);
    const client = new LiveSpecialistsClient();

    const defs = await client.list();

    expect(defs).toEqual([omitted]);
  });

  it('listCatalog pages an unscoped catalog with only limit and the token', async () => {
    mockedRequest
      .mockResolvedValueOnce({ specialists: [COORDINATOR_DEF], nextToken: 'page-2' })
      .mockResolvedValueOnce({ specialists: [USER_DEF] });
    const client = new LiveSpecialistsClient();

    const defs = await client.list();

    expect(mockedRequest.mock.calls).toEqual([
      ['specialist.list', { limit: 500 }],
      ['specialist.list', { limit: 500, nextToken: 'page-2' }],
    ]);
    expect(defs).toEqual([COORDINATOR_DEF, USER_DEF]);
  });

  it.each(['orchestrator', 'internal'] as const)(
    'preserves the %s role from the daemon catalog',
    async (role) => {
      const definition: SpecialistDef = { ...COORDINATOR_DEF, role };
      mockedRequest.mockResolvedValueOnce({ specialists: [definition] });

      expect(await new LiveSpecialistsClient().list()).toEqual([definition]);
      expect(mockedRequest).toHaveBeenCalledWith('specialist.list', { limit: 500 });
    },
  );

  it.each([undefined, 'codex'])(
    'list forwards optional provider %j and preserves its resolved effort',
    async (provider) => {
      const def = {
        ...COORDINATOR_DEF,
        resolvedProvider: provider ?? 'auggie',
        resolvedModel: 'shared-model-id',
        resolvedReasoningEffort: provider === 'codex' ? 'low' : 'high',
      };
      mockedRequest.mockResolvedValueOnce({ specialists: [def] });
      const client: SpecialistsClient = new LiveSpecialistsClient();

      expect(await client.list(provider)).toEqual([def]);
      expect(mockedRequest.mock.calls).toEqual([
        provider === undefined
          ? ['specialist.list', { limit: 500 }]
          : ['specialist.list', { provider, limit: 500 }],
      ]);
    },
  );

  it('keeps a default subscription independent of provider-scoped list calls', async () => {
    const scoped = {
      ...COORDINATOR_DEF,
      resolvedProvider: 'codex',
      resolvedReasoningEffort: 'low',
    };
    mockedRequest
      .mockResolvedValueOnce({ specialists: [scoped] })
      .mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
    const client: SpecialistsClient = new LiveSpecialistsClient();
    expect(await client.list('codex')).toEqual([scoped]);
    const handler = vi.fn();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() => expect(handler).toHaveBeenCalledExactlyOnceWith([COORDINATOR_DEF]));
    expect(mockedRequest.mock.calls).toEqual([
      ['specialist.list', { provider: 'codex', limit: 500 }],
      ['specialist.list', { limit: 500 }],
    ]);
    unsubscribe();
  });

  it('listCatalog forwards projectOnly without includeProject and preserves paging', async () => {
    const projectDef: SpecialistDef = {
      ...USER_DEF,
      id: 'project-only',
      source: 'project',
      path: '/repo/.intent/specialists/project-only.md',
    };
    const projectDiag = [
      {
        path: '/repo/.claude/agents/bad.md',
        source: 'project' as const,
        code: 'invalid' as const,
        message: 'bad project file',
      },
    ];
    mockedRequest
      .mockResolvedValueOnce({
        specialists: [projectDef],
        importDiagnostics: projectDiag,
        nextToken: 'p2',
      })
      .mockResolvedValueOnce({ specialists: [], nextToken: null });
    const client = new LiveSpecialistsClient();

    const catalog = await client.listCatalog('codex', 'ws-1', { projectOnly: true });

    expect(mockedRequest.mock.calls).toEqual([
      [
        'specialist.list',
        { provider: 'codex', workspaceId: 'ws-1', projectOnly: true, limit: 500 },
      ],
      [
        'specialist.list',
        { provider: 'codex', workspaceId: 'ws-1', projectOnly: true, limit: 500, nextToken: 'p2' },
      ],
    ]);
    expect(catalog).toEqual({
      specialists: [projectDef],
      importDiagnostics: projectDiag,
    });
  });

  it.each([
    ['exact capability 1', { server: { capabilities: { specialistProjectOnly: 1 } } }, true],
    ['missing capability', { server: { capabilities: {} } }, false],
    ['boolean capability', { server: { capabilities: { specialistProjectOnly: true } } }, false],
    [
      'unknown capability version',
      { server: { capabilities: { specialistProjectOnly: 2 } } },
      false,
    ],
  ])('supportsProjectOnly checks client.hello (%s)', async (_label, helloReply, expected) => {
    mockedRequest.mockResolvedValueOnce(helloReply);
    const client = new LiveSpecialistsClient();

    await expect(client.supportsProjectOnly()).resolves.toBe(expected);
  });

  it('supportsProjectOnly returns undefined on UNAVAILABLE hello and false on non-transient errors', async () => {
    const client = new LiveSpecialistsClient();
    mockedRequest.mockRejectedValueOnce(
      Object.assign(new Error('hello unavailable'), { code: 'UNAVAILABLE' }),
    );
    await expect(client.supportsProjectOnly()).resolves.toBeUndefined();

    mockedRequest.mockRejectedValueOnce(new Error('method not found'));
    await expect(client.supportsProjectOnly()).resolves.toBe(false);
  });

  it('caches unscoped global listCatalog reads until invalidated and deduplicates concurrent reads', async () => {
    let release!: (value: { specialists: SpecialistDef[]; nextToken: null }) => void;
    mockedRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const client = new LiveSpecialistsClient();

    const first = client.listCatalog();
    const second = client.listCatalog();
    release({ specialists: [COORDINATOR_DEF], nextToken: null });

    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual({ specialists: [COORDINATOR_DEF], importDiagnostics: undefined });
    expect(b).toEqual({ specialists: [COORDINATOR_DEF], importDiagnostics: undefined });
    expect(a.specialists).not.toBe(b.specialists);
    expect(mockedRequest).toHaveBeenCalledTimes(1);

    // Subsequent unscoped global read hits cache (0 extra wire calls).
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [COORDINATOR_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(1);

    // Project-scoped mutations do not invalidate the global cache.
    mockedRequest.mockResolvedValueOnce({ specialist: USER_DEF });
    await client.edit('reviewer', USER_DEF, 'project', '/ws/path', 'ws-1');
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [COORDINATOR_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(2);

    // Explicit invalidation forces a fresh wire read.
    client.invalidateGlobalCatalog();
    mockedRequest.mockResolvedValueOnce({ specialists: [USER_DEF], nextToken: null });
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [USER_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(3);
  });

  it('does not populate cache after in-flight invalidation, clears rejected in-flight reads, and invalidates on reconnect/events without a subscriber', async () => {
    let notify: NotificationCallback | undefined;
    let reconnect: (() => void) | undefined;
    mockedOnNotification.mockImplementation((cb) => {
      notify = cb;
      return vi.fn();
    });
    mockedOnReconnected.mockImplementation((cb) => {
      reconnect = cb;
      return vi.fn();
    });

    const client = new LiveSpecialistsClient();

    // 1. Invalidating while an unscoped read is in flight discards its cache write.
    let resolveStale!: (value: { specialists: SpecialistDef[]; nextToken: null }) => void;
    mockedRequest.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStale = resolve;
        }),
    );
    const stalePromise = client.listCatalog();
    client.invalidateGlobalCatalog();
    resolveStale({ specialists: [COORDINATOR_DEF], nextToken: null });
    await stalePromise;

    mockedRequest.mockResolvedValueOnce({ specialists: [USER_DEF], nextToken: null });
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [USER_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(2);

    // 2. Reconnect without an active subscriber clears the cache.
    reconnect?.();
    mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF], nextToken: null });
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [COORDINATOR_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(3);

    // 3. Wrapped events.event specialists:changed without a subscriber clears the cache.
    notify?.({
      method: 'events.event',
      params: { event: { type: 'specialists:changed', workspaceId: '' } },
    });
    mockedRequest.mockRejectedValueOnce(new Error('transient error'));
    await expect(client.listCatalog()).rejects.toThrow('transient error');

    // 4. A rejected in-flight read clears cleanly so the next caller retries.
    mockedRequest.mockResolvedValueOnce({ specialists: [USER_DEF], nextToken: null });
    await expect(client.listCatalog()).resolves.toEqual({
      specialists: [USER_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(5);
  });

  it('does not cache malformed or unhydrated global specialist catalogs', async () => {
    const client = new LiveSpecialistsClient();

    // Malformed response (missing specialists array) is not cached.
    mockedRequest.mockResolvedValueOnce({});
    expect(await client.listCatalog()).toEqual({ specialists: [], importDiagnostics: undefined });
    mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF], nextToken: null });
    expect(await client.listCatalog()).toEqual({
      specialists: [COORDINATOR_DEF],
      importDiagnostics: undefined,
    });
    expect(mockedRequest).toHaveBeenCalledTimes(2);

    // Unhydrated prompt (specialist.get failed) is not cached.
    client.invalidateGlobalCatalog();
    const omitted: SpecialistDef = {
      ...USER_DEF,
      prompt: undefined,
      behaviorPrompt: undefined,
      behaviorPromptOmitted: true,
    };
    mockedRequest
      .mockResolvedValueOnce({ specialists: [omitted], nextToken: null })
      .mockRejectedValueOnce(new Error('get failed'));
    const degraded = await client.listCatalog();
    expect(degraded.specialists[0].behaviorPromptOmitted).toBe(true);

    mockedRequest.mockResolvedValueOnce({ specialists: [USER_DEF], nextToken: null });
    expect(await client.listCatalog()).toEqual({
      specialists: [USER_DEF],
      importDiagnostics: undefined,
    });
  });

  it('list folds a malformed result (no specialists array) to an empty list', async () => {
    mockedRequest.mockResolvedValueOnce({});
    const client = new LiveSpecialistsClient();

    expect(await client.list()).toEqual([]);
  });

  it('list folds a transport failure to an empty list (picker falls back to hardcoded SPECIALISTS)', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('uds boom'));
    const client = new LiveSpecialistsClient();

    expect(await client.list()).toEqual([]);
  });

  describe('subscribe (specialists:changed live refetch)', () => {
    afterEach(() => vi.useRealTimers());

    it('emits an initial snapshot and registers specialist and skill change subscriptions', async () => {
      mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);

      // Exact daemon subscription wire shape.
      expect(mockedSubscribe).toHaveBeenCalledWith({
        eventTypes: ['specialists:changed', 'skills:changed'],
      });
      await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]));
      expect(handler).toHaveBeenCalledTimes(1);
      unsubscribe();
    });

    it('refetches specialist.list and emits the fresh resolved view on specialists:changed', async () => {
      vi.useFakeTimers();
      let notify: NotificationCallback | undefined;
      mockedOnNotification.mockImplementation((cb) => {
        notify = cb;
        return vi.fn();
      });
      mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]);
      handler.mockClear();

      mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, USER_DEF] });
      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-1' } });
      await vi.advanceTimersByTimeAsync(100);

      // Refetch is the global specialist.list (no workspaceId).
      expect(mockedRequest).toHaveBeenLastCalledWith('specialist.list', { limit: 500 });
      expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF, USER_DEF]);
      unsubscribe();
    });

    it('debounces a burst of specialists:changed events into one refetch', async () => {
      vi.useFakeTimers();
      let notify: NotificationCallback | undefined;
      mockedOnNotification.mockImplementation((cb) => {
        notify = cb;
        return vi.fn();
      });
      mockedRequest.mockResolvedValue({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      expect(mockedRequest).toHaveBeenCalledTimes(1); // initial snapshot

      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-1' } });
      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-2' } });
      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-3' } });
      await vi.advanceTimersByTimeAsync(200);

      expect(mockedRequest).toHaveBeenCalledTimes(2); // initial + ONE debounced refetch
      unsubscribe();
    });

    it('ignores non-matching notifications', async () => {
      vi.useFakeTimers();
      let notify: NotificationCallback | undefined;
      mockedOnNotification.mockImplementation((cb) => {
        notify = cb;
        return vi.fn();
      });
      mockedRequest.mockResolvedValue({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      handler.mockClear();

      notify?.({ method: 'workspace:updated', params: { workspaceId: 'ws-1' } });
      await vi.advanceTimersByTimeAsync(200);

      expect(mockedRequest).toHaveBeenCalledTimes(1); // initial snapshot only
      expect(handler).not.toHaveBeenCalled();
      unsubscribe();
    });

    it('unsubscribes from the daemon subscription and removes the listener on dispose', async () => {
      const removeListener = vi.fn();
      mockedOnNotification.mockImplementation(() => removeListener);
      mockedSubscribe.mockResolvedValueOnce({ subscriptionId: 'sub-42' });
      mockedRequest.mockResolvedValueOnce({ specialists: [] });
      const client = new LiveSpecialistsClient();

      const unsubscribe = client.subscribe(vi.fn());
      await vi.waitFor(() => expect(mockedSubscribe).toHaveBeenCalled());
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(mockedUnsubscribe).not.toHaveBeenCalled();

      unsubscribe();

      expect(removeListener).toHaveBeenCalled();
      expect(mockedUnsubscribe).toHaveBeenCalledWith('sub-42');
    });

    it('releases a daemon subscription that resolves after dispose (late-resolve guard)', async () => {
      let resolveSubscribe!: (value: { subscriptionId: string }) => void;
      mockedSubscribe.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSubscribe = resolve;
        }),
      );
      mockedRequest.mockResolvedValueOnce({ specialists: [] });
      const client = new LiveSpecialistsClient();

      const unsubscribe = client.subscribe(vi.fn());
      unsubscribe();
      expect(mockedUnsubscribe).not.toHaveBeenCalled();

      resolveSubscribe({ subscriptionId: 'sub-late' });
      await vi.waitFor(() => expect(mockedUnsubscribe).toHaveBeenCalledWith('sub-late'));
    });

    it('cancels a pending debounced refetch and stops emitting after dispose', async () => {
      vi.useFakeTimers();
      let notify: NotificationCallback | undefined;
      mockedOnNotification.mockImplementation((cb) => {
        notify = cb;
        return vi.fn();
      });
      mockedRequest.mockResolvedValue({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      handler.mockClear();

      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-1' } });
      unsubscribe(); // dispose before the debounce timer fires
      await vi.advanceTimersByTimeAsync(200);

      expect(mockedRequest).toHaveBeenCalledTimes(1); // no refetch after dispose
      expect(handler).not.toHaveBeenCalled();
    });

    it('handles subscription registration failure gracefully (keeps the snapshot)', async () => {
      mockedSubscribe.mockRejectedValueOnce(new Error('subscribe boom'));
      mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);

      await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]));
      unsubscribe();
      expect(mockedUnsubscribe).not.toHaveBeenCalled();
    });

    it('keeps the last known-good view when the event-driven refetch fails (#610)', async () => {
      vi.useFakeTimers();
      let notify: NotificationCallback | undefined;
      mockedOnNotification.mockImplementation((cb) => {
        notify = cb;
        return vi.fn();
      });
      mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, USER_DEF] });
      const client = new LiveSpecialistsClient();

      const handler = vi.fn();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF, USER_DEF]);
      handler.mockClear();

      // Transient transport failure on the refetch: NO emit — the handler
      // (and thus the store) keeps the prior resolved view instead of [].
      mockedRequest.mockRejectedValueOnce(new Error('uds boom'));
      notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-1' } });
      await vi.advanceTimersByTimeAsync(200);

      expect(handler).not.toHaveBeenCalled();
      unsubscribe();
    });

    describe('reconnect (RESUB-1, #609)', () => {
      it('re-issues the subscribe and refetches the snapshot once on reconnect', async () => {
        let reconnect: (() => void) | undefined;
        mockedOnReconnected.mockImplementation((cb) => {
          reconnect = cb;
          return vi.fn();
        });
        mockedSubscribe
          .mockResolvedValueOnce({ subscriptionId: 'sub-1' })
          .mockResolvedValueOnce({ subscriptionId: 'sub-2' });
        mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
        const client = new LiveSpecialistsClient();

        const handler = vi.fn();
        const unsubscribe = client.subscribe(handler);
        await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]));
        expect(mockedSubscribe).toHaveBeenCalledTimes(1);
        handler.mockClear();
        mockedRequest.mockClear();

        mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF, USER_DEF] });
        reconnect?.();

        // Re-subscribe with the same wire shape + exactly one snapshot refetch.
        expect(mockedSubscribe).toHaveBeenCalledTimes(2);
        expect(mockedSubscribe).toHaveBeenLastCalledWith({
          eventTypes: ['specialists:changed', 'skills:changed'],
        });
        await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF, USER_DEF]));
        expect(mockedRequest).toHaveBeenCalledTimes(1);
        expect(mockedRequest).toHaveBeenCalledWith('specialist.list', { limit: 500 });

        // The refreshed id is released on dispose.
        unsubscribe();
        expect(mockedUnsubscribe).toHaveBeenCalledWith('sub-2');
      });

      it('cancels a pending debounced refetch on reconnect (exactly one refetch)', async () => {
        vi.useFakeTimers();
        let notify: NotificationCallback | undefined;
        mockedOnNotification.mockImplementation((cb) => {
          notify = cb;
          return vi.fn();
        });
        let reconnect: (() => void) | undefined;
        mockedOnReconnected.mockImplementation((cb) => {
          reconnect = cb;
          return vi.fn();
        });
        mockedRequest.mockResolvedValue({ specialists: [COORDINATOR_DEF] });
        const client = new LiveSpecialistsClient();

        const handler = vi.fn();
        const unsubscribe = client.subscribe(handler);
        await vi.advanceTimersByTimeAsync(0);
        expect(mockedRequest).toHaveBeenCalledTimes(1); // initial snapshot
        mockedRequest.mockClear();

        // A specialists:changed burst arms the debounce timer, then the
        // reconnect lands before it fires: the pending timer is cancelled and
        // the reconnect refetch is the ONLY specialist.list call.
        notify?.({ method: 'specialists:changed', params: { workspaceId: 'ws-1' } });
        reconnect?.();
        await vi.advanceTimersByTimeAsync(0);
        expect(mockedRequest).toHaveBeenCalledTimes(1); // immediate reconnect refetch

        await vi.advanceTimersByTimeAsync(200); // past the debounce window
        expect(mockedRequest).toHaveBeenCalledTimes(1); // no extra debounced refetch
        unsubscribe();
      });

      it('keeps the last known-good view when the reconnect refetch fails', async () => {
        let reconnect: (() => void) | undefined;
        mockedOnReconnected.mockImplementation((cb) => {
          reconnect = cb;
          return vi.fn();
        });
        mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
        const client = new LiveSpecialistsClient();

        const handler = vi.fn();
        const unsubscribe = client.subscribe(handler);
        await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]));
        handler.mockClear();

        mockedRequest.mockRejectedValueOnce(new Error('uds boom'));
        reconnect?.();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(handler).not.toHaveBeenCalled();
        unsubscribe();
      });

      it('does nothing when a reconnect races a dispose', async () => {
        let reconnect: (() => void) | undefined;
        mockedOnReconnected.mockImplementation((cb) => {
          reconnect = cb;
          return vi.fn();
        });
        mockedRequest.mockResolvedValueOnce({ specialists: [COORDINATOR_DEF] });
        const client = new LiveSpecialistsClient();

        const handler = vi.fn();
        const unsubscribe = client.subscribe(handler);
        await vi.waitFor(() => expect(handler).toHaveBeenCalledWith([COORDINATOR_DEF]));
        expect(mockedSubscribe).toHaveBeenCalledTimes(1);
        handler.mockClear();
        mockedRequest.mockClear();

        unsubscribe();
        mockedUnsubscribe.mockClear();
        reconnect?.();
        await new Promise((resolve) => setTimeout(resolve, 0));

        // No re-subscribe, no refetch, no emit after dispose.
        expect(mockedSubscribe).toHaveBeenCalledTimes(1);
        expect(mockedRequest).not.toHaveBeenCalled();
        expect(handler).not.toHaveBeenCalled();
      });

      it('releases a re-subscribe that resolves after a dispose (reconnect late-resolve guard)', async () => {
        let reconnect: (() => void) | undefined;
        mockedOnReconnected.mockImplementation((cb) => {
          reconnect = cb;
          return vi.fn();
        });
        mockedSubscribe.mockResolvedValueOnce({ subscriptionId: 'sub-1' });
        mockedRequest.mockResolvedValue({ specialists: [COORDINATOR_DEF] });
        const client = new LiveSpecialistsClient();

        const unsubscribe = client.subscribe(vi.fn());
        await vi.waitFor(() => expect(mockedSubscribe).toHaveBeenCalledTimes(1));

        // Reconnect: the re-subscribe stays in flight while the dispose lands.
        let resolveSubscribe!: (value: { subscriptionId: string }) => void;
        mockedSubscribe.mockReturnValueOnce(
          new Promise((resolve) => {
            resolveSubscribe = resolve;
          }),
        );
        reconnect?.();
        unsubscribe();
        expect(mockedUnsubscribe).not.toHaveBeenCalled();

        resolveSubscribe({ subscriptionId: 'sub-late' });
        await vi.waitFor(() => expect(mockedUnsubscribe).toHaveBeenCalledWith('sub-late'));
      });
    });
  });

  describe('write methods (create/edit/delete)', () => {
    it('create forwards specialist.create with id/spec and optional scope/workspacePath', async () => {
      const newSpec: SpecialistDef = {
        id: 'reviewer',
        name: 'Reviewer',
        description: 'Reviews diffs',
        modelOptions: [{ model: 'opencode:kimi-k3', hint: 'Use for broad review' }],
        prompt: 'You review code changes.',
        behaviorPrompt: 'You review code changes.',
        source: 'user',
        isCustomized: true,
      };
      mockedRequest.mockResolvedValueOnce({ specialist: newSpec });
      const client = new LiveSpecialistsClient();

      const result = await client.create('reviewer', newSpec);

      expect(result).toEqual(newSpec);
      expect(mockedRequest).toHaveBeenCalledWith('specialist.create', {
        id: 'reviewer',
        spec: newSpec,
      });
    });

    it('create includes scope=project when provided', async () => {
      const newSpec: SpecialistDef = {
        id: 'reviewer',
        name: 'Reviewer',
        description: 'Reviews diffs',
        prompt: 'body',
        behaviorPrompt: 'body',
        source: 'project',
        isCustomized: true,
      };
      mockedRequest.mockResolvedValueOnce({ specialist: newSpec });
      const client = new LiveSpecialistsClient();

      await client.create('reviewer', newSpec, 'project', '/ws/path');

      expect(mockedRequest).toHaveBeenCalledWith('specialist.create', {
        id: 'reviewer',
        spec: newSpec,
        scope: 'project',
        workspacePath: '/ws/path',
      });
    });

    it('create propagates daemon errors without swallowing (existing id in scope)', async () => {
      mockedRequest.mockRejectedValueOnce(
        new Error('specialist already exists in user scope: reviewer'),
      );
      const client = new LiveSpecialistsClient();
      const spec: SpecialistDef = {
        id: 'reviewer',
        name: 'Reviewer',
        description: 'd',
        prompt: 'p',
        behaviorPrompt: 'p',
        source: 'user',
      };

      await expect(client.create('reviewer', spec)).rejects.toThrow(
        'specialist already exists in user scope: reviewer',
      );
    });

    it('edit forwards specialist.edit with id/spec/scope and optional workspacePath', async () => {
      const editedSpec: SpecialistDef = {
        id: 'reviewer',
        name: 'Reviewer v2',
        description: 'Reviews diffs carefully',
        prompt: 'v2',
        behaviorPrompt: 'v2',
        source: 'user',
        isCustomized: true,
      };
      mockedRequest.mockResolvedValueOnce({ specialist: editedSpec });
      const client = new LiveSpecialistsClient();

      const result = await client.edit('reviewer', editedSpec, 'user');

      expect(result).toEqual(editedSpec);
      expect(mockedRequest).toHaveBeenCalledWith('specialist.edit', {
        id: 'reviewer',
        spec: editedSpec,
        scope: 'user',
      });
    });

    it('edit includes workspacePath when provided', async () => {
      const editedSpec: SpecialistDef = {
        id: 'implementor',
        name: 'Implementor',
        description: 'd',
        prompt: 'p',
        behaviorPrompt: 'p',
        source: 'project',
        isCustomized: true,
      };
      mockedRequest.mockResolvedValueOnce({ specialist: editedSpec });
      const client = new LiveSpecialistsClient();

      await client.edit('implementor', editedSpec, 'project', '/ws/path');

      expect(mockedRequest).toHaveBeenCalledWith('specialist.edit', {
        id: 'implementor',
        spec: editedSpec,
        scope: 'project',
        workspacePath: '/ws/path',
      });
    });

    it('edit propagates daemon errors without swallowing (missing file)', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('specialist not found in user scope: missing'));
      const client = new LiveSpecialistsClient();
      const spec: SpecialistDef = {
        id: 'missing',
        name: 'Missing',
        description: 'd',
        prompt: 'p',
        behaviorPrompt: 'p',
        source: 'user',
      };

      await expect(client.edit('missing', spec, 'user')).rejects.toThrow(
        'specialist not found in user scope: missing',
      );
    });

    it('delete forwards specialist.delete with id/scope and optional workspacePath', async () => {
      mockedRequest.mockResolvedValueOnce({ success: true });
      const client = new LiveSpecialistsClient();

      const result = await client.delete('reviewer', 'user');

      expect(result).toEqual({ success: true });
      expect(mockedRequest).toHaveBeenCalledWith('specialist.delete', {
        id: 'reviewer',
        scope: 'user',
      });
    });

    it('delete includes workspacePath when provided', async () => {
      mockedRequest.mockResolvedValueOnce({ success: true });
      const client = new LiveSpecialistsClient();

      await client.delete('implementor', 'project', '/ws/path');

      expect(mockedRequest).toHaveBeenCalledWith('specialist.delete', {
        id: 'implementor',
        scope: 'project',
        workspacePath: '/ws/path',
      });
    });

    it('delete propagates daemon errors without swallowing (bundled is read-only)', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('bundled specialists are read-only'));
      const client = new LiveSpecialistsClient();

      await expect(client.delete('implementor', 'user')).rejects.toThrow(
        'bundled specialists are read-only',
      );
    });

    it('delete propagates daemon errors when file is missing', async () => {
      mockedRequest.mockRejectedValueOnce(new Error('specialist not found in user scope: missing'));
      const client = new LiveSpecialistsClient();

      await expect(client.delete('missing', 'user')).rejects.toThrow(
        'specialist not found in user scope: missing',
      );
    });
  });
});

it('routes list and project mutations without changing user-library writes', async () => {
  mockedRequest.mockResolvedValue({ specialists: [], specialist: { id: 'custom' }, success: true });
  const client = new LiveSpecialistsClient();
  await client.list('codex', 'workspace-A');
  expect(mockedRequest).toHaveBeenLastCalledWith('specialist.list', {
    provider: 'codex',
    workspaceId: 'workspace-A',
    limit: 500,
  });
  await client.delete('custom', 'project', '/repo', 'workspace-A');
  expect(mockedRequest).toHaveBeenLastCalledWith('specialist.delete', {
    id: 'custom',
    scope: 'project',
    workspacePath: '/repo',
    workspaceId: 'workspace-A',
  });
  await client.delete('custom', 'user', undefined, 'workspace-A');
  expect(mockedRequest).toHaveBeenLastCalledWith('specialist.delete', {
    id: 'custom',
    scope: 'user',
  });
});
