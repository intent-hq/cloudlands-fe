/**
 * applyReasoningEffort — the session-level reasoning-effort writer behind the
 * chat-input effort control. FAKE client/store seams only, covering both the
 * first-class `agent.update` `reasoningEffort` wire and the legacy
 * compound-model `agent.setModel` wire.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel, type Task } from 'redux-saga';
import { withLegacyPrincipal } from '../../test/fixtures/principal-state';
import { CURRENT_PROTOCOL_VERSION } from '../../test/current-protocol-version';

const mockSetReasoningEffort = vi.hoisted(() =>
  vi.fn(
    async (_params: { agentId: string; workspaceId: string; reasoningEffort: string | null }) =>
      ({ success: true }) as { success: boolean; error?: string },
  ),
);
const mockSetModel = vi.hoisted(() =>
  vi.fn(async (_agentId: string, modelId: string) => ({
    ok: true as const,
    data: { success: true, modelId },
  })),
);
const mockToastError = vi.hoisted(() => vi.fn());
// The writer re-reads the session before rolling back, so the fake store keeps
// a mutable `reasoningEffort` that dispatches mirror — that is what lets a
// concurrent change be observed.
const storeState = vi.hoisted(() => ({
  agentSessions: {
    byAgentId: {} as Record<
      string,
      {
        reasoningEffort?: string | null;
        model?: string;
        provider?: string;
        metadata?: { provider?: string };
      }
    >,
  },
  daemonHealth: { stats: { protocolVersion: null as string | null } }, // Set per test in beforeEach.
}));
const mockDispatch = vi.hoisted(() => vi.fn());

vi.mock('$lib/client', () => ({
  appClient: { agents: { setReasoningEffort: mockSetReasoningEffort } },
}));
vi.mock('./agent.client', () => ({ agentClient: { setModel: mockSetModel } }));
vi.mock('$store/renderer/store', async () => {
  const { createAppStoreMockModule } =
    await import('$store/renderer/utils/test-helpers/store-mock');
  const module = createAppStoreMockModule({
    state: () =>
      withLegacyPrincipal({
        ...storeState,
        agentModel: mutationState,
        agentSessions: {
          byAgentId: {
            'agent-1': { workspaceId: 'ws-1', ...storeState.agentSessions.byAgentId['agent-1'] },
          },
        },
        connections: { hasReceivedList: true, windowBackendId: 'local' },
        guestSessions: { hasReceivedList: true, sessions: { ids: [], map: {} } },
        workspace: {
          workspaces: { ids: ['ws-1'], map: { 'ws-1': { id: 'ws-1', myRole: 'owner' } } },
        },
      }),
    dispatch: (action) => {
      mutationState = agentModelReducer(mutationState, action);
      if (action.type === updateSession.type) mockDispatch(action);
      channel.put(action);
      return action;
    },
  });
  const { select } = await import('redux-saga/effects');
  const createSelector = module.store.createSelector;
  module.store.createSelector = (fn) => {
    const selector = createSelector(fn);
    selector.effect = function* (...args) {
      return yield select(fn, ...args);
    };
    return selector;
  };
  return module;
});
vi.mock('$store/renderer/slices/agent-session/agent-session-selectors', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('$store/renderer/slices/agent-session/agent-session-selectors')
  >()),
  selectAgentProvider: {
    select: (_state: unknown, agentId: string) => {
      const session = storeState.agentSessions.byAgentId[agentId];
      return session?.provider ?? session?.metadata?.provider;
    },
  },
}));
vi.mock('$store/renderer/slices/model/model-selectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$store/renderer/slices/model/model-selectors')>()),
  selectAgentModelEffortLevels: {
    select: (_state: unknown, agentId: string) => {
      const model = storeState.agentSessions.byAgentId[agentId]?.model;
      return model?.startsWith('gpt5.6-')
        ? ['none', 'low', 'medium', 'high', 'xhigh', 'max']
        : ['low', 'medium', 'high', 'xhigh'];
    },
  },
}));
vi.mock('$lib/components/patterns/notify', () => ({ notify: { error: mockToastError } }));

import { updateSession } from '$store/renderer/slices/agent-session/agent-session-slice';
import { agentModelReducer } from '$store/renderer/slices/agent-model/agent-model-slice';
import { agentModelSaga } from '$store/renderer/slices/agent-model/sagas/agent-model-saga';
import { store } from '$store/renderer/store';
import {
  applyReasoningEffort,
  markReasoningEffortIntent,
  reconcileAgentReasoningEffort,
  releaseReasoningEffortIntent,
} from './reasoning-effort';

let channel: ReturnType<typeof stdChannel>;
let task: Task;
let mutationState = agentModelReducer(undefined, { type: 'init' });
beforeEach(() => {
  mutationState = agentModelReducer(undefined, { type: 'init' });
  channel = stdChannel();
  task = runSaga(
    { channel, dispatch: store.dispatch, getState: () => store.state },
    agentModelSaga,
  );
});
afterEach(() => task.cancel());

function setStoredEffort(agentId: string, effort: string | null) {
  storeState.agentSessions.byAgentId[agentId] = {
    ...storeState.agentSessions.byAgentId[agentId],
    reasoningEffort: effort,
  };
}

describe('applyReasoningEffort', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetReasoningEffort.mockResolvedValue({ success: true });
    mockSetModel.mockImplementation(async (_agentId: string, modelId: string) => ({
      ok: true,
      data: { success: true, modelId },
    }));
    storeState.agentSessions.byAgentId = {};
    storeState.daemonHealth.stats.protocolVersion = CURRENT_PROTOCOL_VERSION;
    mockDispatch.mockImplementation((action: { payload?: unknown[] }) => {
      const [agentId, patch] = (action.payload ?? []) as [
        string,
        { reasoningEffort?: string | null },
      ];
      if (agentId && patch && 'reasoningEffort' in patch) {
        setStoredEffort(agentId, patch.reasoningEffort ?? null);
      }
    });
  });

  it('dispatches the session field optimistically then forwards the mutation', async () => {
    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'high', null);

    expect(applied).toBe(true);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith(
      updateSession('agent-1', { reasoningEffort: 'high' }, { reasoningEffortSource: 'control' }),
    );
    expect(mockSetReasoningEffort).toHaveBeenCalledWith({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    });
  });

  it('forwards an explicit null to clear back to the provider default', async () => {
    await applyReasoningEffort('agent-1', 'ws-1', null, 'high');

    expect(mockSetReasoningEffort).toHaveBeenCalledWith({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: null,
    });
  });

  it('uses the compound-model agent.setModel wire when the daemon lacks the reasoningEffort field', async () => {
    storeState.daemonHealth.stats.protocolVersion = '5.1'; // fixture-protocol-version: legacy compound-model effort wire (before 5.2)
    storeState.agentSessions.byAgentId['agent-1'] = {
      reasoningEffort: null,
      model: 'gpt-5.3-codex',
      provider: 'codex',
    };

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'high', null);

    expect(applied).toBe(true);
    expect(mockSetReasoningEffort).not.toHaveBeenCalled();
    expect(mockSetModel).toHaveBeenCalledWith('agent-1', 'gpt-5.3-codex/high', 'ws-1', 'codex');
  });

  it('resolves a legacy provider from session metadata before building the model id', async () => {
    storeState.daemonHealth.stats.protocolVersion = '5.1'; // fixture-protocol-version: legacy compound-model effort wire (before 5.2)
    storeState.agentSessions.byAgentId['agent-1'] = {
      reasoningEffort: null,
      model: 'gpt-5.1-codex',
      metadata: { provider: 'codex' },
    };

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'high', null);

    expect(applied).toBe(true);
    expect(mockSetModel).toHaveBeenCalledWith('agent-1', 'gpt-5.1-codex/high', 'ws-1', 'codex');
  });

  it('uses catalog-advertised legacy effort variants for an Auggie model', async () => {
    storeState.daemonHealth.stats.protocolVersion = '5.1'; // fixture-protocol-version: legacy compound-model effort wire (before 5.2)
    storeState.agentSessions.byAgentId['agent-1'] = {
      reasoningEffort: null,
      model: 'gpt5.6-sol',
      provider: 'auggie',
    };

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'max', null);

    expect(applied).toBe(true);
    expect(mockSetReasoningEffort).not.toHaveBeenCalled();
    expect(mockSetModel).toHaveBeenCalledWith('agent-1', 'gpt5.6-sol/max', 'ws-1', 'auggie');
  });

  it('clears a legacy compound-model effort by selecting the base model', async () => {
    storeState.daemonHealth.stats.protocolVersion = '5.1'; // fixture-protocol-version: legacy compound-model effort wire (before 5.2)
    storeState.agentSessions.byAgentId['agent-1'] = {
      reasoningEffort: 'high',
      model: 'gpt-5.3-codex/high',
      provider: 'codex',
    };

    await applyReasoningEffort('agent-1', 'ws-1', null, 'high');

    expect(mockSetModel).toHaveBeenCalledWith('agent-1', 'gpt-5.3-codex', 'ws-1', 'codex');
  });

  it('reverts to the previous effort and surfaces the error on rejection', async () => {
    mockSetReasoningEffort.mockResolvedValue({ success: false, error: 'unsupported' });

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'xhigh', 'low');

    expect(applied).toBe(false);
    expect(mockDispatch).toHaveBeenLastCalledWith(
      updateSession('agent-1', { reasoningEffort: 'low' }),
    );
    expect(mockToastError).toHaveBeenCalledWith('unsupported');
  });

  it('does not clobber a newer effort that landed while the mutation was in flight', async () => {
    mockSetReasoningEffort.mockImplementation(async ({ agentId }) => {
      // A second change (or a daemon `agent:updated`) wins the race.
      setStoredEffort(agentId, 'medium');
      return { success: false, error: 'unsupported' };
    });

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'xhigh', 'low');

    expect(applied).toBe(false);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(storeState.agentSessions.byAgentId['agent-1']?.reasoningEffort).toBe('medium');
  });

  it('skips the failure rollback and toast when canMutate is false after the await', async () => {
    let canMutate = true;
    mockSetReasoningEffort.mockImplementation(async () => {
      // The role flips (owner → guest) while the request is pending.
      canMutate = false;
      return { success: false, error: 'unsupported' };
    });

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'xhigh', 'low', {
      canMutate: () => canMutate,
    });

    expect(applied).toBe(false);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(mockDispatch).toHaveBeenCalledWith(
      updateSession('agent-1', { reasoningEffort: 'xhigh' }, { reasoningEffortSource: 'control' }),
    );
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('still rolls back and toasts when canMutate stays true', async () => {
    mockSetReasoningEffort.mockResolvedValue({ success: false, error: 'unsupported' });

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'xhigh', 'low', {
      canMutate: () => true,
    });

    expect(applied).toBe(false);
    expect(mockDispatch).toHaveBeenLastCalledWith(
      updateSession('agent-1', { reasoningEffort: 'low' }),
    );
    expect(mockToastError).toHaveBeenCalledWith('unsupported');
  });

  it('suppresses a late failure toast if the caller is disposed during rollback', async () => {
    mockSetReasoningEffort.mockResolvedValue({ success: false, error: 'unsupported' });
    let live = true;
    mockDispatch.mockImplementation(
      (action: { payload: [string, { reasoningEffort: string }] }) => {
        const [agentId, patch] = action.payload;
        setStoredEffort(agentId, patch.reasoningEffort);
        if (patch.reasoningEffort === 'low') live = false;
      },
    );

    const applied = await applyReasoningEffort('agent-1', 'ws-1', 'high', 'low', {
      canMutate: () => live,
    });

    expect(applied).toBe(false);
    expect(storeState.agentSessions.byAgentId['agent-1']?.reasoningEffort).toBe('low');
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'serializes overlapping choices and rolls back to the accepted baseline (first accepted: %s)',
    async (accepted) => {
      let settle!: (result: { success: boolean; error?: string }) => void;
      mockSetReasoningEffort.mockImplementationOnce(
        () => new Promise((resolve) => (settle = resolve)),
      );
      mockSetReasoningEffort.mockResolvedValueOnce({ success: false, error: 'latest failed' });
      const first = applyReasoningEffort('agent-1', 'ws-1', 'low', null);
      const latest = applyReasoningEffort('agent-1', 'ws-1', 'high', 'medium');
      expect(mockSetReasoningEffort).toHaveBeenCalledTimes(1);
      expect(storeState.agentSessions.byAgentId['agent-1'].reasoningEffort).toBe('high');
      settle({ success: accepted, error: 'old failed' });
      expect(await first).toBe(accepted);
      expect(await latest).toBe(false);
      expect(storeState.agentSessions.byAgentId['agent-1'].reasoningEffort).toBe(
        accepted ? 'low' : null,
      );
      expect(mockToastError).toHaveBeenCalledExactlyOnceWith('latest failed');
      expect(await applyReasoningEffort('agent-1', 'ws-1', 'medium', accepted ? 'low' : null)).toBe(
        true,
      );
    },
  );

  it('does not roll back a newer coalescing choice with the same effort value', async () => {
    let settle!: (result: { success: boolean; error?: string }) => void;
    mockSetReasoningEffort.mockImplementationOnce(
      () => new Promise((resolve) => (settle = resolve)),
    );
    const first = applyReasoningEffort('agent-1', 'ws-1', 'high', null);
    const intent = markReasoningEffortIntent('agent-1', 'ws-1');
    settle({ success: false, error: 'old failed' });
    expect(await first).toBe(false);
    expect(storeState.agentSessions.byAgentId['agent-1'].reasoningEffort).toBe('high');
    expect(mockToastError).not.toHaveBeenCalled();
    expect(
      await applyReasoningEffort('agent-1', 'ws-1', 'high', null, { source: 'encoder', intent }),
    ).toBe(true);
  });

  it.each([false, true])(
    'reconciles a released issued success only when its caller permits it (%s)',
    async (canReconcile) => {
      let settle!: (result: { success: boolean }) => void;
      mockSetReasoningEffort.mockImplementationOnce(
        () => new Promise((resolve) => (settle = resolve)),
      );
      let live = true;
      const intent = markReasoningEffortIntent('agent-1', 'ws-1');
      const writing = applyReasoningEffort('agent-1', 'ws-1', 'low', null, {
        source: 'encoder',
        intent,
        canSend: () => live,
        canMutate: () => live,
        canReconcileAccepted: () => canReconcile,
      });
      live = false;
      releaseReasoningEffortIntent('agent-1', 'ws-1', intent);
      setStoredEffort('agent-1', null);
      settle({ success: true });
      expect(await writing).toBe(true);
      expect(storeState.agentSessions.byAgentId['agent-1'].reasoningEffort).toBe(
        canReconcile ? 'low' : null,
      );
      expect(mockSetReasoningEffort).toHaveBeenCalledTimes(1);
      expect(mockToastError).not.toHaveBeenCalled();
    },
  );
});

describe('reconcileAgentReasoningEffort', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSetReasoningEffort.mockResolvedValue({ success: true });
    storeState.agentSessions.byAgentId = {};
    mockDispatch.mockImplementation((action: { payload?: unknown[] }) => {
      const [agentId, patch] = (action.payload ?? []) as [
        string,
        { reasoningEffort?: string | null },
      ];
      if (agentId && patch && 'reasoningEffort' in patch) {
        setStoredEffort(agentId, patch.reasoningEffort ?? null);
      }
    });
  });

  it('persists a nearest supported effort after a model change', async () => {
    setStoredEffort('agent-1', 'xhigh');

    await reconcileAgentReasoningEffort('agent-1', 'ws-1', 'xhigh', ['low', 'high']);

    expect(mockSetReasoningEffort).toHaveBeenCalledWith({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    });
  });

  it('does not write when the current effort remains supported', async () => {
    setStoredEffort('agent-1', 'high');

    await reconcileAgentReasoningEffort('agent-1', 'ws-1', 'high', ['low', 'high']);

    expect(mockSetReasoningEffort).not.toHaveBeenCalled();
  });

  it('persists null when the new model advertises no effort levels', async () => {
    setStoredEffort('agent-1', 'high');

    await reconcileAgentReasoningEffort('agent-1', 'ws-1', 'high', undefined);

    expect(mockSetReasoningEffort).toHaveBeenCalledWith({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: null,
    });
  });

  it('forwards canMutate so a lock flip mid-flight skips the failure rollback', async () => {
    setStoredEffort('agent-1', 'xhigh');
    let canMutate = true;
    mockSetReasoningEffort.mockImplementation(async () => {
      canMutate = false;
      return { success: false, error: 'unsupported' };
    });

    const applied = await reconcileAgentReasoningEffort('agent-1', 'ws-1', 'xhigh', ['low'], {
      canMutate: () => canMutate,
    });

    expect(applied).toBe(false);
    expect(mockDispatch).toHaveBeenCalledTimes(1);
    expect(storeState.agentSessions.byAgentId['agent-1']?.reasoningEffort).toBe('low');
    expect(mockToastError).not.toHaveBeenCalled();
  });
});
