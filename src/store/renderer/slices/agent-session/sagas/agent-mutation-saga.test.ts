import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
import { runSaga, stdChannel, type Task } from 'redux-saga';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  getConversation: vi.fn(),
  updateSpecialist: vi.fn(),
  rename: vi.fn(),
  setNotificationsMuted: vi.fn(),
  setPinned: vi.fn(),
  setPermissionPolicy: vi.fn(),
  setAutoApproveProposedWorkspaces: vi.fn(),
  setBackground: vi.fn(),
  stop: vi.fn(),
  cancelSubscriptions: vi.fn(),
  deleteAgent: vi.fn(),
  cancelDelete: vi.fn(),
  dismissQuestions: vi.fn(),
  resolveProposal: vi.fn(),
  restore: vi.fn(),
  retire: vi.fn(),
  supportsRetirement: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  dismiss: vi.fn(),
}));
vi.mock('$lib/client', () => ({
  appClient: {
    agents: {
      get: mocks.get,
      getConversation: mocks.getConversation,
      updateSpecialist: mocks.updateSpecialist,
      rename: mocks.rename,
      setNotificationsMuted: mocks.setNotificationsMuted,
      setPinned: mocks.setPinned,
      setPermissionPolicy: mocks.setPermissionPolicy,
      setAutoApproveProposedWorkspaces: mocks.setAutoApproveProposedWorkspaces,
      setBackground: mocks.setBackground,
      stop: mocks.stop,
      cancelSubscriptions: mocks.cancelSubscriptions,
      delete: mocks.deleteAgent,
      cancelDelete: mocks.cancelDelete,
      dismissQuestions: mocks.dismissQuestions,
      resolveProposal: mocks.resolveProposal,
      restore: mocks.restore,
      retire: mocks.retire,
      supportsRetirement: mocks.supportsRetirement,
    },
  },
}));
vi.mock('$lib/components/patterns/notify', async () => ({
  ...(await vi.importActual('$lib/components/ui/toast/toast-countdown')),
  notify: { warning: mocks.warning, error: mocks.error, dismiss: mocks.dismiss },
}));

import {
  clearPendingAgentDeletions,
  getPendingAgentDeletion,
  listPendingAgentDeletions,
  removePendingAgentDeletion,
  setPendingAgentDeletion,
} from '$features/agent/utils/pending-agent-deletions';
import { agentAttentionToastId } from '$features/agent/agent-attention-toast-service';
import { claimAgentReadOwnership } from '$features/agent/agent-read-ownership';
import { loadChatTranscript } from '$features/agent/chat-read-service';
import { store as appStore } from '$store/renderer/store';
import type { AgentSession, Workspace } from '$shared/types';
import { createCollection } from '@themislib/themis/utils/collections/collection-utils';
import { AgentStatus } from '$shared/types';
import {
  refreshWorkspaceSubscriptionEntriesRequested,
  removeWatchedAgent,
} from '../../agent-subscription-ui/agent-subscription-ui-slice';
import { selectAgentSubscriptions } from '../../agent-subscription-ui/agent-subscription-ui-selectors';
import {
  connectionsListReceived,
  connectionsReducer,
  initialState as connectionsInitialState,
} from '../../connections/connections-slice';
import {
  guestSessionsListReceived,
  guestSessionsReducer,
  initialState as guestSessionsInitialState,
} from '../../guest-sessions/guest-sessions-slice';
import type { GuestSessionRecord } from '../../guest-sessions/guest-sessions-types';
import {
  connectionStatusChanged,
  daemonHealthReducer,
  initialState as daemonHealthInitialState,
} from '../../daemon-health/daemon-health-slice';
import { initialState as workspaceInitialState } from '../../workspace/workspace-slice';
import {
  activateAgentRequested,
  agentRetirementSupportRequested,
  agentRetirementSupportReceived,
  deleteAgentWithUndoRequested,
  deleteAgentsWithUndoRequested,
  deleteAgentSessionRequested,
  renameAgentSessionRequested,
  restoreAgentSessionRequested,
  restoreRetiredAgentRequested,
  retireAgentRequested,
  retireAgentsRequested,
  saveAgentSessionRequested,
  setAgentNotificationsMutedRequested,
  setAgentPinnedRequested,
  setAgentPermissionPolicyRequested,
  setAgentAutoApproveProposedWorkspacesRequested,
  setAgentBackgroundRequested,
  undoAgentDeletionRequested,
  undoAgentDeletionsRequested,
  initialState as workspaceAgentsInitialState,
  workspaceAgentsReducer,
} from '../../workspace-agents/workspace-agents-slice';
import { selectWorkspaceAgentIds } from '../../workspace-agents/workspace-agents-selectors';
import {
  agentProposalResolveRequested,
  agentSessionDismissQuestionsRequested,
  agentSessionReducer,
  bulkUpsertSessions,
  FE_OWNED_FIELD_POLICY,
  initialState as agentSessionInitialState,
  removeSession,
  restoreStoredSessions,
  updateSession,
  upsertSession,
} from '../agent-session-slice';
import type { FeOwnedSessionState, StoredAgentSession } from '../agent-session-types';
import {
  agentScopedProposalKey,
  proposalResolutionReconciled,
} from '../../proposal-lifecycle/proposal-lifecycle-slice';
import { selectAgentSession } from '../agent-session-selectors';
import { TOAST_COUNTDOWN_CLASS } from '$lib/components/patterns/notify';
import { AGENT_DELETION_TOMBSTONE_TTL_MS, agentMutationSaga } from './agent-mutation-saga';
import {
  agentMutationUiReducer,
  agentMutationUiRequested,
  agentMutationUiReleased,
  agentMutationUiConsumed,
  agentMutationUiFinished,
} from '../../agent-mutation-ui/agent-mutation-ui-slice';
import { selectAgentMutationUi } from '../../agent-mutation-ui/agent-mutation-ui-selectors';

const WS = 'ws-mutation';
const A1 = 'agent-1';
// Flush microtasks so the forked showUndoToast dynamic import settles before
// the next dispatch (its in-flight import races showError's otherwise).
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function session(id = A1, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    backendSessionId: `backend-${id}`,
    workspaceId: WS,
    name: id,
    status: AgentStatus.Active,
    messages: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as AgentSession;
}

/**
 * Run the saga against a static state snapshot, or (`live`) against a store whose
 * `agentSessions` slice is folded through the real reducer on every dispatch, so
 * mid-request selects observe earlier writes the way the app store does.
 */
const GUEST_SESSION: GuestSessionRecord = {
  id: 'guest-1',
  label: 'studio.local',
  host: '10.0.0.5',
  hosts: ['10.0.0.5'],
  port: 8443,
  fingerprint: 'AB:CD',
  tcAddress: null,
  hostname: 'studio.local',
  principalId: 'prin-guest',
  login: 'octocat',
  tokenEncrypted: true,
  updatedAt: 1,
};

/**
 * Window identity for the delete gate: a settled owner window (guest session
 * list hydrated, no joined host) or a settled guest window (the window's
 * backend id is a joined host).
 */
function windowIdentity(guest = false) {
  return withLegacyPrincipal(
    {
      workspace: {
        ...workspaceInitialState,
        hasLoaded: true,
        workspaces: createCollection('id', [
          { id: WS, myRole: guest ? 'collaborator' : 'owner' } as Workspace,
        ]),
      },
      daemonHealth: { ...daemonHealthInitialState },
      connections: guest
        ? connectionsReducer(
            connectionsInitialState,
            connectionsListReceived({
              connections: [],
              activeId: GUEST_SESSION.id,
              windowBackendId: GUEST_SESSION.id,
            }),
          )
        : connectionsInitialState,
      guestSessions: guestSessionsReducer(
        guestSessionsInitialState,
        guestSessionsListReceived({
          sessions: guest ? [GUEST_SESSION] : [],
          openIds: [],
          connectedIds: [],
        }),
      ),
    },
    guest ? 'guest' : 'owner',
  );
}

function start(
  sessions: Record<string, AgentSession> = { [A1]: session() },
  { live = false, guest = false }: { live?: boolean; guest?: boolean } = {},
) {
  const channel = stdChannel();
  const dispatched: any[] = [];
  const identity = windowIdentity(guest);
  let state = {
    ...identity,
    agentSessions: { ...agentSessionInitialState, byAgentId: sessions },
    agentMutationUi: agentMutationUiReducer.initialState,
    workspaceAgents: workspaceAgentsInitialState,
  };
  const dispatch = (action: any) => {
    if (live) {
      state = {
        ...state,
        agentSessions: agentSessionReducer(state.agentSessions, action),
        agentMutationUi: agentMutationUiReducer(state.agentMutationUi, action),
        connections: connectionsReducer(state.connections, action),
        daemonHealth: daemonHealthReducer(state.daemonHealth, action),
      };
    }
    dispatched.push(action);
    channel.put(action);
    return action;
  };
  const task = runSaga({ channel, getState: () => state, dispatch }, agentMutationSaga);
  return { channel, dispatched, dispatch, task, getState: () => state };
}

async function stop(task: Task): Promise<void> {
  task.cancel();
  await task.toPromise();
}

describe('agentMutationSaga', () => {
  beforeAll(() => appStore.init());

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.deleteAgent.mockResolvedValue({ success: true });
    mocks.supportsRetirement.mockResolvedValue(true);
  });

  afterEach(() => {
    clearPendingAgentDeletions();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it.each(['background', 'specialist rollback'] as const)(
    'preserves untouched fetched metadata during real %s projection',
    async (operation) => {
      vi.useRealTimers();
      const { admitLegacyPrincipal } = await import('../../../../../test/fixtures/principal-state');
      const { createMockWorkspace } =
        await import('../../../../../test/factories/workspace.factory');
      const { setWorkspaceEntity } = await import('../../workspace/workspace-slice');
      const { ensureAgentSession } = await import('$features/agent/agent-read-service');
      admitLegacyPrincipal();
      appStore.dispatch(setWorkspaceEntity(createMockWorkspace({ id: WS, myRole: 'owner' })));
      const prior = session(A1, {
        metadata: {
          specialist: 'optimistic',
          behaviorPrompt: 'new prompt',
          specialistName: 'New name',
          provider: 'before',
        },
      });
      appStore.dispatch(bulkUpsertSessions([prior]));
      let resolve!: (value: AgentSession) => void;
      mocks.get.mockImplementationOnce(
        () =>
          new Promise<AgentSession>((done) => {
            resolve = done;
          }),
      );
      const cancel = appStore.runSaga(agentMutationSaga);
      try {
        const read = ensureAgentSession(A1, WS);
        if (operation === 'background') {
          mocks.setBackground.mockResolvedValue({ success: true });
          const action = setAgentBackgroundRequested(WS, A1, true);
          appStore.dispatch(action);
          await action.promise;
        } else {
          mocks.updateSpecialist.mockResolvedValue({ success: false, error: 'rejected' });
          const action = saveAgentSessionRequested(WS, A1, true, {
            specialistUpdate: { specialist: 'optimistic', rememberSpecialist: true },
            specialistRollback: {
              metadataPatch: {
                specialist: { op: 'clear' },
                behaviorPrompt: { op: 'clear' },
                specialistName: { op: 'clear' },
              },
              model: prior.model,
            },
          });
          const failed = expect(action.promise).rejects.toThrow('rejected');
          appStore.dispatch(action);
          await failed;
        }
        resolve({
          ...prior,
          metadata: {
            specialist: 'fetched',
            behaviorPrompt: 'old prompt',
            specialistName: 'Old name',
            provider: 'fetched-provider',
            taskNoteId: 'new-detail',
          },
        });
        await read;
        const stored = appStore.state.agentSessions.byAgentId[A1];
        expect(stored.metadata).toMatchObject({
          provider: 'fetched-provider',
          taskNoteId: 'new-detail',
        });
        if (operation === 'background') {
          expect(stored.isBackground).toBe(true);
          expect(stored.metadata).toMatchObject({ isBackground: true, specialist: 'fetched' });
        } else {
          expect(stored.metadata?.specialist).toBeUndefined();
          expect(stored.metadata?.behaviorPrompt).toBeUndefined();
          expect(stored.metadata?.specialistName).toBeUndefined();
        }
        expect(mocks.get).toHaveBeenCalledTimes(1);
      } finally {
        cancel();
      }
    },
  );

  it('settles a cancelled mode request and releases its pending state', async () => {
    mocks.setBackground.mockReturnValue(new Promise(() => {}));
    const run = start({ [A1]: session() }, { live: true });
    const action = setAgentBackgroundRequested(WS, A1, true);
    const rejected = expect(action.promise).rejects.toThrow("Couldn't change agent mode");
    run.dispatch(action);
    await settle();
    expect(run.getState().agentSessions.backgroundModePending?.[A1]).toBe(true);
    await stop(run.task);
    await rejected;
    expect(run.getState().agentSessions.backgroundModePending?.[A1]).toBeUndefined();
    expect(run.getState().agentSessions.byAgentId[A1].isBackground).toBeUndefined();
  });

  it('does not publish a mode response into an agent now owned by another workspace', async () => {
    let resolve!: (result: { success: boolean }) => void;
    mocks.setBackground.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const run = start({ [A1]: session() }, { live: true });
    const action = setAgentBackgroundRequested(WS, A1, true);
    run.dispatch(action);
    await settle();
    run.dispatch(
      updateSession(A1, { workspaceId: 'other-workspace' as AgentSession['workspaceId'] }),
    );
    resolve({ success: true });
    await action.promise;
    expect(run.getState().agentSessions.byAgentId[A1].isBackground).toBeUndefined();
    expect(run.getState().agentSessions.backgroundModePending?.[A1]).toBeUndefined();
    await stop(run.task);
  });

  it('restores through agents.get, preserves hydrated messages, and settles success', async () => {
    const messages = [{ id: 'm1', role: 'user', contentBlocks: [], timestamp: '2026-01-01' }];
    const existing = session(A1, { backendSessionId: null, messages } as Partial<AgentSession>);
    mocks.get.mockResolvedValue(session(A1, { messages: [] }));
    const { channel, dispatched, task } = start({ [A1]: existing });
    const action = restoreAgentSessionRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).resolves.toEqual(expect.objectContaining({ id: A1, messages }));
    expect(mocks.get).toHaveBeenCalledWith(A1, WS);
    const upsert = dispatched.find((candidate) => candidate.type === bulkUpsertSessions.type);
    expect(upsert.payload[0][0]).toEqual(expect.objectContaining({ id: A1, messages }));
    await stop(task);
  });

  it('publishes retirement support only for the probed connection', async () => {
    let resolve!: (supported: boolean) => void;
    mocks.supportsRetirement.mockImplementationOnce(
      () =>
        new Promise<boolean>((done) => {
          resolve = done;
        }),
    );
    const { channel, dispatched, task, getState } = start();
    const action = agentRetirementSupportRequested();
    channel.put(action);
    getState().daemonHealth.connectionGeneration++;
    resolve(true);
    await expect(action.promise).resolves.toBe(true);
    expect(dispatched.some((a) => a.type === agentRetirementSupportReceived.type)).toBe(false);
    const next = agentRetirementSupportRequested();
    channel.put(next);
    await next.promise;
    expect(dispatched.find((a) => a.type === agentRetirementSupportReceived.type)?.payload).toEqual(
      [1, true],
    );
    await stop(task);
  });

  it('reuses retirement support known for this connection without probing again', async () => {
    const { channel, getState, task } = start();
    getState().workspaceAgents = {
      ...workspaceAgentsInitialState,
      retirementSupport: {
        connectionGeneration: getState().daemonHealth.connectionGeneration,
        supported: true,
      },
    };
    const action = agentRetirementSupportRequested();
    channel.put(action);
    await expect(action.promise).resolves.toBe(true);
    expect(mocks.supportsRetirement).not.toHaveBeenCalled();

    getState().daemonHealth.connectionGeneration++;
    mocks.supportsRetirement.mockResolvedValueOnce(false);
    const next = agentRetirementSupportRequested();
    channel.put(next);
    await expect(next.promise).resolves.toBe(false);
    expect(mocks.supportsRetirement).toHaveBeenCalledOnce();
    await stop(task);
  });

  it('retires only after daemon success and preserves the conversation', async () => {
    const existing = session();
    mocks.retire.mockResolvedValue({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
    const { channel, dispatched, task } = start({ [A1]: existing });
    const action = retireAgentRequested(WS, A1);
    channel.put(action);
    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.retire).toHaveBeenCalledExactlyOnceWith(A1, WS);
    const patch = dispatched.find((candidate) => candidate.type === updateSession.type);
    expect(patch.payload).toEqual([A1, { retiredAt: '2026-09-28T08:00:00Z' }]);
    expect(dispatched.some((candidate) => candidate.type === removeSession.type)).toBe(false);
    await stop(task);
  });

  it('rejects a retirement failure without marking the session retired', async () => {
    mocks.retire.mockResolvedValue({ success: false, error: 'A descendant is running' });
    const { channel, dispatched, task } = start();
    const action = retireAgentRequested(WS, A1);
    channel.put(action);
    await expect(action.promise).rejects.toThrow('A descendant is running');
    expect(dispatched.some((candidate) => candidate.type === updateSession.type)).toBe(false);
    await stop(task);
  });

  it.each(['local Restore', 'restored metadata'])(
    'does not undo %s when an older retirement response arrives late',
    async (restoredBy) => {
      let finishRetire!: (result: { success: true; retiredAt: string }) => void;
      mocks.retire.mockReturnValue(new Promise((resolve) => (finishRetire = resolve)));
      mocks.restore.mockResolvedValue({ success: true });
      mocks.get.mockResolvedValue(session());
      const existing = session();
      const harness = start({ [A1]: existing }, { live: true });
      const retire = retireAgentRequested(WS, A1);
      harness.channel.put(retire);
      await settle();
      expect(mocks.retire).toHaveBeenCalledExactlyOnceWith(A1, WS);

      // The retirement event refresh can expose Restore before its RPC replies.
      harness.dispatch(updateSession(A1, { retiredAt: '2026-09-28T08:00:00Z' }));
      if (restoredBy === 'local Restore') {
        const restore = restoreRetiredAgentRequested(WS, A1);
        harness.channel.put(restore);
        await expect(restore.promise).resolves.toBeUndefined();
      } else {
        harness.dispatch(bulkUpsertSessions([session(A1, { updatedAt: '2026-09-28T09:00:00Z' })]));
      }
      expect(harness.getState().agentSessions.byAgentId[A1].retiredAt).toBeUndefined();

      finishRetire({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
      await expect(retire.promise).resolves.toBeUndefined();
      expect(harness.getState().agentSessions.byAgentId[A1].retiredAt).toBeUndefined();
      expect(harness.getState().agentSessions.byAgentId[A1].messages).toEqual(existing.messages);
      expect(mocks.get).toHaveBeenCalledWith(A1, WS);
      await stop(harness.task);
    },
  );

  it.each(['retire', 'restore'] as const)(
    '%s never changes a foreign workspace row already present at dispatch',
    async (operation) => {
      const foreign = session(A1, { workspaceId: 'ws-other', retiredAt: '2026-09-28T09:00:00Z' });
      mocks.retire.mockResolvedValue({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
      mocks.restore.mockResolvedValue({ success: true });
      const harness = start({ [A1]: foreign }, { live: true });
      const action =
        operation === 'retire'
          ? retireAgentRequested(WS, A1)
          : restoreRetiredAgentRequested(WS, A1);
      harness.channel.put(action);
      await expect(action.promise).resolves.toBeUndefined();
      expect(harness.getState().agentSessions.byAgentId[A1]).toEqual(foreign);
      expect(mocks.get).not.toHaveBeenCalled();
      await stop(harness.task);
    },
  );

  it.each(['retire', 'restore'] as const)(
    '%s ignores its late result after workspace ownership changes',
    async (operation) => {
      let finish!: (result: { success: true; retiredAt: string }) => void;
      mocks[operation].mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const harness = start(undefined, { live: true });
      const action =
        operation === 'retire'
          ? retireAgentRequested(WS, A1)
          : restoreRetiredAgentRequested(WS, A1);
      harness.channel.put(action);
      await settle();
      expect(mocks[operation]).toHaveBeenCalledWith(A1, WS);
      harness.dispatch(
        bulkUpsertSessions([
          session(A1, {
            workspaceId: 'ws-other',
            retiredAt: '2026-09-28T09:00:00Z',
          }),
        ]),
      );
      const foreign = harness.getState().agentSessions.byAgentId[A1];
      finish({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
      await expect(action.promise).resolves.toBeUndefined();
      expect(harness.getState().agentSessions.byAgentId[A1]).toBe(foreign);
      expect(mocks.get).not.toHaveBeenCalled();
      await stop(harness.task);
    },
  );

  it.each(['retire', 'restore'] as const)(
    '%s ignores its late result after a replacement read lifetime returns to the same workspace',
    async (operation) => {
      let finish!: (result: { success: true; retiredAt: string }) => void;
      mocks[operation].mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const existing = session(A1, { retiredAt: '2026-09-28T09:00:00Z' });
      const harness = start({ [A1]: existing }, { live: true });
      const action =
        operation === 'retire'
          ? retireAgentRequested(WS, A1)
          : restoreRetiredAgentRequested(WS, A1);
      harness.channel.put(action);
      await settle();
      claimAgentReadOwnership(A1, 'ws-other');
      claimAgentReadOwnership(A1, WS);
      finish({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
      await expect(action.promise).resolves.toBeUndefined();
      expect(harness.getState().agentSessions.byAgentId[A1]).toEqual(existing);
      expect(mocks.get).not.toHaveBeenCalled();
      await stop(harness.task);
    },
  );

  it('captures retirement ownership before awaiting capability discovery', async () => {
    let finishCapability!: (supported: boolean) => void;
    mocks.supportsRetirement.mockReturnValueOnce(
      new Promise((resolve) => (finishCapability = resolve)),
    );
    mocks.retire.mockResolvedValue({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
    const harness = start(undefined, { live: true });
    const action = retireAgentRequested(WS, A1);
    harness.channel.put(action);
    harness.dispatch(bulkUpsertSessions([session(A1, { workspaceId: 'ws-other' })]));
    const foreign = harness.getState().agentSessions.byAgentId[A1];
    finishCapability(true);
    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.retire).toHaveBeenCalledWith(A1, WS);
    expect(harness.getState().agentSessions.byAgentId[A1]).toBe(foreign);
    expect(mocks.get).not.toHaveBeenCalled();
    await stop(harness.task);
  });

  it('allows collaborators to steer retirement', async () => {
    mocks.retire.mockResolvedValue({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
    const { channel, task } = start(undefined, { guest: true });
    const action = retireAgentRequested(WS, A1);
    channel.put(action);
    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.retire).toHaveBeenCalledExactlyOnceWith(A1, WS);
    await stop(task);
  });

  it('reconciles instead of patching a retirement response from an old connection', async () => {
    let finishRetire!: (result: { success: true; retiredAt: string }) => void;
    mocks.retire.mockReturnValue(new Promise((resolve) => (finishRetire = resolve)));
    mocks.get.mockResolvedValue(session());
    const harness = start(undefined, { live: true });
    const before = harness.getState().agentSessions.byAgentId[A1];
    const action = retireAgentRequested(WS, A1);
    harness.channel.put(action);
    await settle();
    expect(mocks.retire).toHaveBeenCalledExactlyOnceWith(A1, WS);
    harness.getState().daemonHealth.connectionGeneration++;
    finishRetire({ success: true, retiredAt: '2026-09-28T08:00:00Z' });

    await expect(action.promise).resolves.toBeUndefined();
    expect(harness.getState().agentSessions.byAgentId[A1]).toBe(before);
    expect(harness.dispatched.some((candidate) => candidate.type === updateSession.type)).toBe(
      false,
    );
    expect(mocks.get).toHaveBeenCalledWith(A1, WS);
    await stop(harness.task);
  });

  it('refuses unsupported retirement before sending the mutation', async () => {
    mocks.supportsRetirement.mockResolvedValue(false);
    const { channel, task } = start();
    const action = retireAgentRequested(WS, A1);
    channel.put(action);
    await expect(action.promise).rejects.toThrow();
    expect(mocks.retire).not.toHaveBeenCalled();
    await stop(task);
  });

  it('un-retires through agent.restore and clears retiredAt locally on success', async () => {
    const existing = session(A1, { retiredAt: '2026-01-02T00:00:00.000Z' });
    mocks.restore.mockResolvedValue({ success: true });
    const { channel, dispatched, task } = start({ [A1]: existing });
    const action = restoreRetiredAgentRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.restore).toHaveBeenCalledWith(A1, WS);
    const restore = dispatched.find((candidate) => candidate.type === restoreStoredSessions.type);
    expect(restore.payload[0][0]).toEqual(
      expect.objectContaining({ id: A1, retiredAt: undefined }),
    );
    expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(false);
    await stop(task);
  });

  it('surfaces an agent.restore daemon failure as an error toast and rejects', async () => {
    // Per §5.5 a non-retired restore is a no-op success; the documented failure
    // shape is a thrown wire error (e.g. cross-workspace NotFound) that
    // LiveAgentsClient.restore folds into { success: false, error }.
    const existing = session(A1, { retiredAt: '2026-01-02T00:00:00.000Z' });
    mocks.restore.mockResolvedValue({ success: false, error: 'agent not found' });
    const { channel, dispatched, task } = start({ [A1]: existing });
    const action = restoreRetiredAgentRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('agent not found');
    await settle();
    expect(mocks.error).toHaveBeenCalled();
    expect(
      dispatched.find((candidate) => candidate.type === bulkUpsertSessions.type),
    ).toBeUndefined();
    await stop(task);
  });

  it('marks activation failure and rejects the action promise', async () => {
    const existing = session(A1, { backendSessionId: null, status: AgentStatus.Pending });
    mocks.get.mockRejectedValue(new Error('activation failed'));
    const { channel, dispatched, task } = start({ [A1]: existing });
    const action = activateAgentRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('activation failed');
    expect(dispatched).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: updateSession.type,
          payload: [
            A1,
            expect.objectContaining({
              activationState: 'error',
              lastActivationError: 'activation failed',
            }),
          ],
        }),
      ]),
    );
    expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(false);
    await stop(task);
  });

  it('persists a specialist picker change through the agent.update client wrapper', async () => {
    mocks.updateSpecialist.mockResolvedValue({ success: true });
    const { channel, task } = start();
    const action = saveAgentSessionRequested(WS, A1, true, {
      specialistUpdate: {
        specialist: 'spec-writer',
        rememberSpecialist: true,
        model: 'grok4.6',
        systemPrompt: 'Coordinate the work.',
      },
    });
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.updateSpecialist).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      specialist: 'spec-writer',
      rememberSpecialist: true,
      model: 'grok4.6',
      systemPrompt: 'Coordinate the work.',
    });
    await stop(task);
  });

  it('persists clearing the specialist and system prompt as explicit nulls', async () => {
    mocks.updateSpecialist.mockResolvedValue({ success: true });
    const { channel, task } = start();
    const action = saveAgentSessionRequested(WS, A1, true, {
      specialistUpdate: { specialist: null, systemPrompt: null, rememberSpecialist: true },
    });
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.updateSpecialist).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      specialist: null,
      systemPrompt: null,
      rememberSpecialist: true,
    });
    await stop(task);
  });

  it('rolls back an optimistic specialist change and surfaces persistence failure', async () => {
    const previousMetadata = { source: 'chat-panel' };
    const optimistic = session(A1, {
      metadata: {
        ...previousMetadata,
        specialist: 'spec-writer',
        behaviorPrompt: 'Coordinate the work.',
      },
      model: 'grok4.6',
    });
    mocks.updateSpecialist.mockResolvedValue({ success: false, error: 'update rejected' });
    const { channel, dispatched, task } = start({ [A1]: optimistic });
    const action = saveAgentSessionRequested(WS, A1, true, {
      specialistUpdate: {
        specialist: 'spec-writer',
        rememberSpecialist: true,
        model: 'grok4.6',
        systemPrompt: 'Coordinate the work.',
      },
      specialistRollback: {
        metadataPatch: {
          specialist: { op: 'clear' },
          behaviorPrompt: { op: 'clear' },
          specialistName: { op: 'clear' },
        },
        model: 'default-model',
      },
    });
    channel.put(action);

    await expect(action.promise).rejects.toThrow('update rejected');
    expect(dispatched).toContainEqual(
      updateSession(A1, {
        metadataPatch: {
          specialist: { op: 'clear' },
          behaviorPrompt: { op: 'clear' },
          specialistName: { op: 'clear' },
        },
        model: 'default-model',
      }),
    );
    expect(mocks.error).toHaveBeenCalledWith('update rejected');
    await stop(task);
  });

  it('forwards exact rename parameters and settles daemon failure', async () => {
    mocks.rename.mockResolvedValue({ success: false, error: 'rename rejected' });
    const { channel, task } = start();
    const action = renameAgentSessionRequested(WS, A1, 'New Name');
    channel.put(action);

    await expect(action.promise).rejects.toThrow('rename rejected');
    expect(mocks.rename).toHaveBeenCalledWith(A1, 'New Name', WS);
    await stop(task);
  });

  it('owns optimistic rename and restores both original identity fields on failure', async () => {
    const pending = Promise.withResolvers<{ success: false; error: string }>();
    mocks.rename.mockReturnValueOnce(pending.promise);
    const { dispatch, task, getState } = start(
      {
        [A1]: session(A1, {
          name: 'Automatic title',
          nameExplicitlySet: false,
        }),
      },
      { live: true },
    );
    const request = renameAgentSessionRequested(WS, A1, 'Chosen title');
    dispatch(request);
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      name: 'Chosen title',
      nameExplicitlySet: true,
    });
    pending.resolve({ success: false, error: 'refused' });
    await expect(request.promise).rejects.toThrow('refused');
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      name: 'Automatic title',
      nameExplicitlySet: false,
    });
    await stop(task);
  });

  it.each(['Newer title', 'Same title'])(
    'does not undo a newer successful rename to %s',
    async (newerName) => {
      const older = Promise.withResolvers<{ success: false; error: string }>();
      mocks.rename.mockReturnValueOnce(older.promise).mockResolvedValueOnce({ success: true });
      const { dispatch, task, getState } = start(undefined, { live: true });
      const first = renameAgentSessionRequested(WS, A1, 'Same title');
      const second = renameAgentSessionRequested(WS, A1, newerName);
      dispatch(first);
      dispatch(second);
      await second.promise;
      older.resolve({ success: false, error: 'old failure' });
      await expect(first.promise).rejects.toThrow('old failure');
      expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
        name: newerName,
        nameExplicitlySet: true,
      });
      await stop(task);
    },
  );

  it('restores the original identity when overlapping renames both fail', async () => {
    const older = Promise.withResolvers<{ success: false }>();
    const newer = Promise.withResolvers<{ success: false }>();
    mocks.rename.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { dispatch, task, getState } = start(undefined, { live: true });
    const first = renameAgentSessionRequested(WS, A1, 'First');
    const second = renameAgentSessionRequested(WS, A1, 'Second');
    dispatch(first);
    dispatch(second);
    older.resolve({ success: false });
    await expect(first.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]?.name).toBe('Second');
    newer.resolve({ success: false });
    await expect(second.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]?.name).toBe(A1);
    await stop(task);
  });

  it('does not rename or roll back a row owned by another workspace', async () => {
    const pending = Promise.withResolvers<{ success: false }>();
    mocks.rename.mockReturnValueOnce(pending.promise);
    const { dispatch, task, getState } = start(undefined, { live: true });
    const request = renameAgentSessionRequested(WS, A1, 'Pending name');
    dispatch(request);
    claimAgentReadOwnership(A1, 'other-workspace');
    dispatch(
      updateSession(A1, {
        workspaceId: 'other-workspace' as AgentSession['workspaceId'],
        name: 'Pending name',
      }),
    );
    pending.resolve({ success: false });
    await expect(request.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      workspaceId: 'other-workspace',
      name: 'Pending name',
    });
    mocks.rename.mockResolvedValueOnce({ success: false });
    const stale = renameAgentSessionRequested(WS, A1, 'Wrong workspace');
    dispatch(stale);
    await expect(stale.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]?.name).toBe('Pending name');
    await stop(task);
  });

  it('settles cancelled renames without resurrecting a removed row', async () => {
    mocks.rename.mockReturnValueOnce(new Promise(() => {}));
    const { dispatch, task, getState } = start(undefined, { live: true });
    const request = renameAgentSessionRequested(WS, A1, 'Pending');
    dispatch(request);
    dispatch(removeSession(A1));
    await stop(task);
    await expect(request.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]).toBeUndefined();
  });

  it('keeps daemon-hydrated identity when a later optimistic rename and its stale predecessor fail', async () => {
    const older = Promise.withResolvers<{ success: false }>();
    const newer = Promise.withResolvers<{ success: false }>();
    mocks.rename.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { dispatch, task, getState } = start(undefined, { live: true });
    const first = renameAgentSessionRequested(WS, A1, 'First edit');
    dispatch(first);
    dispatch(
      bulkUpsertSessions([session(A1, { name: 'Daemon identity', nameExplicitlySet: false })]),
    );
    const second = renameAgentSessionRequested(WS, A1, 'Second edit');
    dispatch(second);
    newer.resolve({ success: false });
    await expect(second.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      name: 'Daemon identity',
      nameExplicitlySet: false,
    });
    older.resolve({ success: false });
    await expect(first.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      name: 'Daemon identity',
      nameExplicitlySet: false,
    });
    await stop(task);
  });

  it('does not roll back a daemon identity that replaces a pending rename', async () => {
    const pending = Promise.withResolvers<{ success: false }>();
    mocks.rename.mockReturnValueOnce(pending.promise);
    const { dispatch, task, getState } = start(undefined, { live: true });
    const request = renameAgentSessionRequested(WS, A1, 'Pending edit');
    dispatch(request);
    dispatch(bulkUpsertSessions([session(A1, { name: 'Daemon title', nameExplicitlySet: false })]));
    pending.resolve({ success: false });
    await expect(request.promise).rejects.toThrow();
    expect(getState().agentSessions.byAgentId[A1]).toMatchObject({
      name: 'Daemon title',
      nameExplicitlySet: false,
    });
    await stop(task);
  });

  it('deduplicates a UI request while pending, finished, and consumed without blocking a new request', async () => {
    const pending = Promise.withResolvers<{ success: true }>();
    mocks.stop.mockReturnValueOnce(pending.promise).mockResolvedValue({ success: true });
    const { dispatch, task, getState } = start(undefined, { live: true });
    const request = agentMutationUiRequested(WS, 'card', 'stop-1', A1, { kind: 'stop' });
    dispatch(request);
    dispatch(request);
    expect(mocks.stop).toHaveBeenCalledExactlyOnceWith(A1, WS);
    pending.resolve({ success: true });
    await settle();
    dispatch(request);
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')?.status).toBe('succeeded');
    dispatch(agentMutationUiConsumed(WS, 'card', 'stop-1'));
    dispatch(request);
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')).toBeUndefined();
    expect(mocks.stop).toHaveBeenCalledTimes(1);
    dispatch(agentMutationUiRequested(WS, 'card', 'stop-2', A1, { kind: 'stop' }));
    await settle();
    expect(mocks.stop).toHaveBeenCalledTimes(2);
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')).toMatchObject({
      requestId: 'stop-2',
      status: 'succeeded',
    });
    await stop(task);
  });

  it('routes UI intent through the existing worker and isolates released consumers', async () => {
    const pending = Promise.withResolvers<{ success: false; error: string }>();
    mocks.rename.mockReturnValueOnce(pending.promise);
    mocks.stop.mockResolvedValueOnce({ success: true });
    const { dispatch, task, getState, dispatched } = start(undefined, { live: true });
    dispatch(
      agentMutationUiRequested(WS, 'card', 'rename-1', A1, { kind: 'rename', name: 'UI name' }),
    );
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')?.status).toBe('pending');
    dispatch(agentMutationUiReleased(WS, 'card'));
    dispatch(agentMutationUiRequested(WS, 'other-card', 'stop-1', A1, { kind: 'stop' }));
    pending.resolve({ success: false, error: 'refused' });
    await settle();
    await settle();
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')).toBeUndefined();
    expect(selectAgentMutationUi.select(getState() as any, WS, 'other-card')).toMatchObject({
      requestId: 'stop-1',
      status: 'succeeded',
    });
    expect(
      selectAgentMutationUi.select(getState() as any, 'other-workspace', 'other-card'),
    ).toBeUndefined();
    expect(mocks.rename).toHaveBeenCalledExactlyOnceWith(A1, 'UI name', WS);
    expect(mocks.stop).toHaveBeenCalledExactlyOnceWith(A1, WS);
    const original = dispatched.find((item) => item.type === renameAgentSessionRequested.type);
    const failure = dispatched.find(
      (item) => item.type === renameAgentSessionRequested.failure.type,
    );
    expect(failure.payload.seq).toBe(original.seq);
    expect(mocks.error).not.toHaveBeenCalled();
    await stop(task);
  });

  it('publishes correlated cancellation when the mutation owner stops', async () => {
    mocks.stop.mockReturnValueOnce(new Promise(() => {}));
    const { dispatch, task, getState } = start(undefined, { live: true });
    dispatch(agentMutationUiRequested(WS, 'card', 'stop-1', A1, { kind: 'stop' }));
    await stop(task);
    expect(selectAgentMutationUi.select(getState() as any, WS, 'card')).toMatchObject({
      requestId: 'stop-1',
      status: 'cancelled',
    });
  });

  it.each(['backend', 'generation'] as const)(
    'cancels delayed UI success and failure after a %s switch without notifying the new context',
    async (changed) => {
      for (const success of [true, false]) {
        const pending = Promise.withResolvers<{ success: boolean; error?: string }>();
        mocks.rename.mockReturnValueOnce(pending.promise);
        const { dispatch, task, getState, dispatched } = start(undefined, { live: true });
        const requestId = `rename-${success}`;
        dispatch(
          agentMutationUiRequested(WS, 'card', requestId, A1, {
            kind: 'rename',
            name: 'Pending name',
          }),
        );
        if (changed === 'backend') {
          dispatch(
            connectionsListReceived({
              connections: [],
              activeId: 'other',
              windowBackendId: 'other',
            }),
          );
        } else {
          dispatch(connectionStatusChanged('disconnected'));
        }
        pending.resolve({ success, ...(!success ? { error: 'Old backend refused' } : {}) });
        await settle();
        expect(dispatched.filter((item) => item.type === agentMutationUiFinished.type)).toEqual([
          agentMutationUiFinished(WS, 'card', requestId, 'cancelled'),
        ]);
        expect(selectAgentMutationUi.select(getState() as any, WS, 'card')).toMatchObject({
          requestId,
          status: 'cancelled',
        });
        expect(mocks.error).not.toHaveBeenCalled();
        await stop(task);
      }
    },
  );

  it('accepts an undo acknowledgement after the cancellation event has restored the agent', async () => {
    const pending = Promise.withResolvers<{ success: true; cancelled: true }>();
    mocks.cancelDelete.mockReturnValueOnce(pending.promise);
    const { dispatch, task, getState, dispatched } = start(undefined, { live: true });
    const snapshot = session() as StoredAgentSession;
    setPendingAgentDeletion({ wsId: WS, agentId: A1, snapshot });
    dispatch(removeSession(A1));
    const undo = undoAgentDeletionRequested(WS, A1);
    dispatch(undo);
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith(A1, WS);

    // The delete-cancelled bridge can restore/refetch before the RPC settles.
    removePendingAgentDeletion(A1);
    dispatch(restoreStoredSessions([snapshot]));
    dispatch(updateSession(A1, { name: 'Reconciled after cancellation' }));
    pending.resolve({ success: true, cancelled: true });

    await expect(undo.promise).resolves.toBe(true);
    expect(mocks.error).not.toHaveBeenCalled();
    expect(getPendingAgentDeletion(A1)).toBeUndefined();
    expect(getState().agentSessions.byAgentId[A1]?.name).toBe('Reconciled after cancellation');
    expect(dispatched.filter((action) => action.type === restoreStoredSessions.type)).toHaveLength(
      1,
    );
    await stop(task);
  });

  it('never applies an undo acknowledgement to a newer deletion entry', async () => {
    const pending = Promise.withResolvers<{ success: true; cancelled: true }>();
    mocks.cancelDelete.mockReturnValueOnce(pending.promise);
    const { dispatch, task, getState } = start(undefined, { live: true });
    setPendingAgentDeletion({ wsId: WS, agentId: A1, snapshot: session() as StoredAgentSession });
    dispatch(removeSession(A1));
    const undo = undoAgentDeletionRequested(WS, A1);
    dispatch(undo);
    const replacement = { wsId: WS, agentId: A1, snapshot: session() as StoredAgentSession };
    setPendingAgentDeletion(replacement);
    pending.resolve({ success: true, cancelled: true });
    await expect(undo.promise).resolves.toBe(false);
    expect(getPendingAgentDeletion(A1)).toBe(replacement);
    expect(getState().agentSessions.byAgentId[A1]).toBeUndefined();
    const staleWorkspace = undoAgentDeletionRequested('other-workspace', A1);
    dispatch(staleWorkspace);
    await expect(staleWorkspace.promise).resolves.toBe(false);
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith(A1, WS);
    await stop(task);
  });

  it('mutes optimistically, clears hasUnread, and forwards exact agent.update params', async () => {
    mocks.setNotificationsMuted.mockResolvedValue({ success: true });
    const unread = session(A1, {
      lastMessageRole: 'assistant',
      lastMessageId: 'm-9',
      hasUnread: true,
      metadata: { lastSeenMessageId: 'm-5' },
    });
    const { channel, dispatched, task } = start({ [A1]: unread });
    const action = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.setNotificationsMuted).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      notificationsMuted: true,
    });
    expect(dispatched).toContainEqual(
      updateSession(A1, { notificationsMuted: true, hasUnread: false }),
    );
    await stop(task);
  });

  it('unmuting restores hasUnread when the newest assistant message is still unseen', async () => {
    mocks.setNotificationsMuted.mockResolvedValue({ success: true });
    const muted = session(A1, {
      notificationsMuted: true,
      lastMessageRole: 'assistant',
      lastMessageId: 'm-9',
      hasUnread: false,
      metadata: { lastSeenMessageId: 'm-5' },
    });
    const { channel, dispatched, task } = start({ [A1]: muted });
    const action = setAgentNotificationsMutedRequested(WS, A1, false);
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(dispatched).toContainEqual(
      updateSession(A1, { notificationsMuted: false, hasUnread: true }),
    );
    await stop(task);
  });

  it('muting dismisses the sticky attention toast the agent already raised; unmuting does not', async () => {
    mocks.setNotificationsMuted.mockResolvedValue({ success: true });
    const { channel, task } = start({ [A1]: session(A1, { attentionRequestKind: 'blocker' }) });
    const mute = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(mute);
    await expect(mute.promise).resolves.toBeUndefined();
    await settle();
    expect(mocks.dismiss).toHaveBeenCalledWith(agentAttentionToastId(A1));

    mocks.dismiss.mockClear();
    const unmute = setAgentNotificationsMutedRequested(WS, A1, false);
    channel.put(unmute);
    await expect(unmute.promise).resolves.toBeUndefined();
    await settle();
    expect(mocks.dismiss).not.toHaveBeenCalled();
    await stop(task);
  });

  it('a rejected mute leaves the attention toast in place', async () => {
    mocks.setNotificationsMuted.mockResolvedValue({ success: false, error: 'mute rejected' });
    const { channel, task } = start({ [A1]: session(A1, { attentionRequestKind: 'blocker' }) });
    const action = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(action);
    await expect(action.promise).rejects.toThrow('mute rejected');
    await settle();
    expect(mocks.dismiss).not.toHaveBeenCalled();
    await stop(task);
  });

  it('pins optimistically and forwards exact agent.update params', async () => {
    mocks.setPinned.mockResolvedValue({ success: true });
    const { channel, dispatched, task } = start({ [A1]: session(A1, { pinned: false }) });
    const action = setAgentPinnedRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.setPinned).toHaveBeenCalledWith({ agentId: A1, workspaceId: WS, pinned: true });
    expect(dispatched).toContainEqual(updateSession(A1, { pinned: true }));
    await stop(task);
  });

  it('rolls back the optimistic pin and surfaces the daemon failure', async () => {
    mocks.setPinned.mockResolvedValue({ success: false, error: 'pin rejected' });
    const { channel, dispatched, task } = start(
      { [A1]: session(A1, { pinned: false }) },
      { live: true },
    );
    const action = setAgentPinnedRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('pin rejected');
    const updates = dispatched.filter((candidate) => candidate.type === updateSession.type);
    expect(updates).toEqual([
      updateSession(A1, { pinned: true }),
      updateSession(A1, { pinned: false }),
    ]);
    expect(mocks.error).toHaveBeenCalledWith('pin rejected');
    await stop(task);
  });

  it('applies a permission policy optimistically and forwards exact agent.update params', async () => {
    mocks.setPermissionPolicy.mockResolvedValue({ success: true });
    const { channel, dispatched, task } = start({
      [A1]: session(A1, { permissionPolicy: null, effectivePermissionPolicy: 'allow' }),
    });
    const action = setAgentPermissionPolicyRequested(WS, A1, 'interactive');
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.setPermissionPolicy).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      permissionPolicy: 'interactive',
    });
    expect(dispatched).toContainEqual(
      updateSession(A1, {
        permissionPolicy: 'interactive',
        effectivePermissionPolicy: 'interactive',
      }),
    );
    await stop(task);
  });

  it('reconciles a failed permission policy write from agent.get instead of a snapshot', async () => {
    vi.useRealTimers();
    const { admitLegacyPrincipal } = await import('../../../../../test/fixtures/principal-state');
    const { createMockWorkspace } = await import('../../../../../test/factories/workspace.factory');
    const { setWorkspaceEntity } = await import('../../workspace/workspace-slice');
    const { refreshAgentSessionAfterEvent } = await import('$features/agent/agent-read-service');
    admitLegacyPrincipal();
    appStore.dispatch(setWorkspaceEntity(createMockWorkspace({ id: WS, myRole: 'owner' })));
    const prior = session(A1, { permissionPolicy: null, effectivePermissionPolicy: 'allow' });
    appStore.dispatch(bulkUpsertSessions([prior]));
    const failures: Array<(result: { success: false; error: string }) => void> = [];
    mocks.setPermissionPolicy.mockImplementation(
      () => new Promise((resolve) => failures.push(resolve)),
    );
    mocks.get.mockResolvedValue({ ...prior });
    const cancel = appStore.runSaga(agentMutationSaga);
    try {
      // allow → interactive → allow in quick succession; both writes fail.
      const toOn = setAgentPermissionPolicyRequested(WS, A1, 'interactive');
      const toOnFailed = expect(toOn.promise).rejects.toThrow('policy rejected');
      appStore.dispatch(toOn);
      expect(appStore.state.agentSessions.byAgentId[A1].effectivePermissionPolicy).toBe(
        'interactive',
      );
      const toOff = setAgentPermissionPolicyRequested(WS, A1, 'allow');
      const toOffFailed = expect(toOff.promise).rejects.toThrow('policy rejected');
      appStore.dispatch(toOff);
      await vi.waitFor(() => expect(failures).toHaveLength(2));

      failures[0]!({ success: false, error: 'policy rejected' });
      await toOnFailed;
      failures[1]!({ success: false, error: 'policy rejected' });
      await toOffFailed;

      // The switch ends on the daemon's value, not the first flip's snapshot.
      await vi.waitFor(() => {
        const stored = appStore.state.agentSessions.byAgentId[A1];
        expect(mocks.get).toHaveBeenCalled();
        expect(stored.permissionPolicy).toBeNull();
        expect(stored.effectivePermissionPolicy).toBe('allow');
      });
      expect(mocks.error).toHaveBeenCalledWith('policy rejected');
      // Drain the trailing read so no hydration outlives this test.
      await refreshAgentSessionAfterEvent(A1, WS);
    } finally {
      cancel();
      mocks.get.mockReset();
      mocks.setPermissionPolicy.mockReset();
    }
  });

  it('does not restore a captured permission policy snapshot on failure', async () => {
    mocks.setPermissionPolicy.mockResolvedValue({ success: false, error: 'policy rejected' });
    mocks.get.mockResolvedValueOnce(null);
    const { channel, dispatched, task } = start(
      { [A1]: session(A1, { permissionPolicy: null, effectivePermissionPolicy: 'interactive' }) },
      { live: true },
    );
    const action = setAgentPermissionPolicyRequested(WS, A1, 'allow');
    channel.put(action);

    await expect(action.promise).rejects.toThrow('policy rejected');
    const updates = dispatched.filter((candidate) => candidate.type === updateSession.type);
    expect(updates).toEqual([
      updateSession(A1, { permissionPolicy: 'allow', effectivePermissionPolicy: 'allow' }),
    ]);
    expect(mocks.error).toHaveBeenCalledWith('policy rejected');
    await stop(task);
  });

  it('applies autoApproveProposedWorkspaces optimistically and forwards agent.update params', async () => {
    mocks.setAutoApproveProposedWorkspaces.mockResolvedValue({ success: true });
    const { channel, dispatched, task } = start({
      [A1]: session(A1, { autoApproveProposedWorkspaces: false }),
    });
    const action = setAgentAutoApproveProposedWorkspacesRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.setAutoApproveProposedWorkspaces).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      autoApproveProposedWorkspaces: true,
    });
    expect(dispatched).toContainEqual(updateSession(A1, { autoApproveProposedWorkspaces: true }));
    await stop(task);
  });

  it('reconciles a failed autoApproveProposedWorkspaces write and surfaces the error', async () => {
    mocks.setAutoApproveProposedWorkspaces.mockResolvedValue({
      success: false,
      error: 'auto-approve rejected',
    });
    mocks.get.mockResolvedValueOnce(null);
    const { channel, task } = start(
      { [A1]: session(A1, { autoApproveProposedWorkspaces: false }) },
      { live: true },
    );
    const action = setAgentAutoApproveProposedWorkspacesRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('auto-approve rejected');
    expect(mocks.error).toHaveBeenCalledWith('auto-approve rejected');
    await stop(task);
  });

  it('rolls back the optimistic mute and surfaces the daemon failure', async () => {
    mocks.setNotificationsMuted.mockResolvedValue({ success: false, error: 'mute rejected' });
    const unread = session(A1, {
      lastMessageRole: 'assistant',
      lastMessageId: 'm-9',
      hasUnread: true,
      metadata: { lastSeenMessageId: 'm-5' },
    });
    const { channel, dispatched, task } = start({ [A1]: unread }, { live: true });
    const action = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('mute rejected');
    const updates = dispatched.filter((candidate) => candidate.type === updateSession.type);
    expect(updates).toEqual([
      updateSession(A1, { notificationsMuted: true, hasUnread: false }),
      updateSession(A1, { notificationsMuted: undefined, hasUnread: true }),
    ]);
    expect(mocks.error).toHaveBeenCalledWith('mute rejected');
    await stop(task);
  });

  it('rollback re-derives unread from a newer assistant message that landed mid-request', async () => {
    const pending = Promise.withResolvers<{ success: boolean; error?: string }>();
    mocks.setNotificationsMuted.mockReturnValue(pending.promise);
    const seen = session(A1, {
      lastMessageRole: 'assistant',
      lastMessageId: 'm-1',
      hasUnread: false,
      metadata: { lastSeenMessageId: 'm-1' },
    });
    const { channel, dispatch, dispatched, task, getState } = start({ [A1]: seen }, { live: true });
    const action = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(action);
    await settle();
    expect(mocks.setNotificationsMuted).toHaveBeenCalledTimes(1);

    dispatch(updateSession(A1, { lastMessageId: 'm-2', lastMessageRole: 'assistant' }));
    pending.resolve({ success: false, error: 'mute rejected' });

    await expect(action.promise).rejects.toThrow('mute rejected');
    const updates = dispatched.filter((candidate) => candidate.type === updateSession.type);
    expect(updates.at(-1)).toEqual(
      updateSession(A1, { notificationsMuted: undefined, hasUnread: true }),
    );
    const final = selectAgentSession.select(getState() as never, A1);
    expect(final?.notificationsMuted).toBeUndefined();
    expect(final?.hasUnread).toBe(true);
    await stop(task);
  });

  it('rollback re-derives unread after the seen marker advanced mid-request', async () => {
    const pending = Promise.withResolvers<{ success: boolean; error?: string }>();
    mocks.setNotificationsMuted.mockReturnValue(pending.promise);
    const unread = session(A1, {
      lastMessageRole: 'assistant',
      lastMessageId: 'm-9',
      hasUnread: true,
      metadata: { lastSeenMessageId: 'm-5' },
    });
    const { channel, dispatch, dispatched, task, getState } = start(
      { [A1]: unread },
      { live: true },
    );
    const action = setAgentNotificationsMutedRequested(WS, A1, true);
    channel.put(action);
    await settle();
    expect(mocks.setNotificationsMuted).toHaveBeenCalledTimes(1);

    dispatch(
      updateSession(A1, { metadataPatch: { lastSeenMessageId: { op: 'set', value: 'm-9' } } }),
    );
    pending.resolve({ success: false, error: 'mute rejected' });

    await expect(action.promise).rejects.toThrow('mute rejected');
    const updates = dispatched.filter((candidate) => candidate.type === updateSession.type);
    expect(updates.at(-1)).toEqual(
      updateSession(A1, { notificationsMuted: undefined, hasUnread: false }),
    );
    const final = selectAgentSession.select(getState() as never, A1);
    expect(final?.notificationsMuted).toBeUndefined();
    expect(final?.hasUnread).toBe(false);
    await stop(task);
  });

  it('restores an immediately deleted session once and rejects on daemon failure', async () => {
    mocks.deleteAgent.mockResolvedValue({ success: false, error: 'delete rejected' });
    const { channel, dispatched, task } = start();
    const action = deleteAgentSessionRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('delete rejected');
    expect(mocks.deleteAgent).toHaveBeenCalledWith(A1, WS);
    expect(dispatched.filter((candidate) => candidate.type === restoreStoredSessions.type)).toEqual(
      [restoreStoredSessions([session() as StoredAgentSession])],
    );
    await stop(task);
  });

  it('tombstones immediate deletion before a stale conversation read can rehydrate it', async () => {
    const agentId = 'agent-immediate-stale-read';
    const staleSession = session(agentId, { taskNoteId: 'task-stale-read' });
    const conversationStarted = Promise.withResolvers<void>();
    let resolveConversation!: (value: unknown) => void;
    mocks.get.mockResolvedValueOnce(staleSession);
    mocks.getConversation.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveConversation = resolve;
          conversationStarted.resolve();
        }),
    );

    const hydration = loadChatTranscript(agentId);
    // Wait for the held request itself, not the read service's number of microtasks.
    await conversationStarted.promise;
    expect(mocks.getConversation).toHaveBeenCalledWith(
      agentId,
      5,
      undefined,
      undefined,
      undefined,
      WS,
    );

    const { channel, task } = start({ [agentId]: staleSession });
    const deletion = deleteAgentSessionRequested(WS, agentId);
    channel.put(deletion);
    await expect(deletion.promise).resolves.toBeUndefined();
    expect(getPendingAgentDeletion(agentId)).toEqual(
      expect.objectContaining({ wsId: WS, agentId, snapshot: staleSession }),
    );

    resolveConversation({ messages: [], truncated: false, totalMessages: 0, nextToken: null });
    await hydration;
    expect(selectAgentSession.select(appStore.state, agentId)).toBeUndefined();
    expect(selectWorkspaceAgentIds.select(appStore.state, WS)).not.toContain(agentId);
    expect(selectAgentSubscriptions.select(appStore.state, WS, agentId)).toEqual([]);

    await vi.advanceTimersByTimeAsync(AGENT_DELETION_TOMBSTONE_TTL_MS);
    expect(getPendingAgentDeletion(agentId)).toBeUndefined();
    await stop(task);
  });

  it('keeps a newer same-agent immediate-delete tombstone when an older attempt fails', async () => {
    const firstDelete = Promise.withResolvers<{ success: false; error: string }>();
    mocks.deleteAgent
      .mockReturnValueOnce(firstDelete.promise)
      .mockResolvedValueOnce({ success: true });
    const { channel, dispatched, task } = start();

    const first = deleteAgentSessionRequested(WS, A1);
    channel.put(first);
    await settle();
    const firstEntry = getPendingAgentDeletion(A1);

    const second = deleteAgentSessionRequested(WS, A1);
    channel.put(second);
    await expect(second.promise).resolves.toBeUndefined();
    const secondEntry = getPendingAgentDeletion(A1);
    expect(secondEntry).toBeDefined();
    expect(secondEntry).not.toBe(firstEntry);

    firstDelete.resolve({ success: false, error: 'older delete rejected' });
    await expect(first.promise).rejects.toThrow('older delete rejected');
    expect(getPendingAgentDeletion(A1)).toBe(secondEntry);
    expect(dispatched.filter((candidate) => candidate.type === restoreStoredSessions.type)).toEqual(
      [],
    );
    expect(dispatched.filter((candidate) => candidate.type === bulkUpsertSessions.type)).toEqual(
      [],
    );

    await vi.advanceTimersByTimeAsync(AGENT_DELETION_TOMBSTONE_TTL_MS);
    expect(getPendingAgentDeletion(A1)).toBeUndefined();
    await stop(task);
  });

  it('rolls back only the failed agent while a different immediate delete succeeds', async () => {
    const secondAgent = 'agent-2';
    const firstDelete = Promise.withResolvers<{ success: false; error: string }>();
    const secondDelete = Promise.withResolvers<{ success: true }>();
    mocks.deleteAgent
      .mockReturnValueOnce(firstDelete.promise)
      .mockReturnValueOnce(secondDelete.promise);
    const { channel, dispatched, task } = start({
      [A1]: session(),
      [secondAgent]: session(secondAgent),
    });

    const first = deleteAgentSessionRequested(WS, A1);
    const second = deleteAgentSessionRequested(WS, secondAgent);
    channel.put(first);
    channel.put(second);
    await settle();

    firstDelete.resolve({ success: false, error: 'first rejected' });
    await expect(first.promise).rejects.toThrow('first rejected');
    expect(getPendingAgentDeletion(A1)).toBeUndefined();
    expect(getPendingAgentDeletion(secondAgent)).toBeDefined();
    expect(dispatched.filter((candidate) => candidate.type === restoreStoredSessions.type)).toEqual(
      [restoreStoredSessions([session() as StoredAgentSession])],
    );
    expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(false);

    secondDelete.resolve({ success: true });
    await expect(second.promise).resolves.toBeUndefined();
    expect(getPendingAgentDeletion(secondAgent)).toBeDefined();
    await stop(task);
  });

  it('retains the immediate-delete tombstone on cancellation even if the transport later succeeds', async () => {
    const pendingDelete = Promise.withResolvers<{ success: true }>();
    mocks.deleteAgent.mockReturnValueOnce(pendingDelete.promise);
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentSessionRequested(WS, A1);
    channel.put(deletion);
    await settle();
    expect(getPendingAgentDeletion(A1)).toBeDefined();

    task.cancel();
    await task.toPromise();
    await expect(deletion.promise).rejects.toThrow();
    expect(getPendingAgentDeletion(A1)).toBeDefined();
    pendingDelete.resolve({ success: true });
    await settle();
    expect(dispatched.filter((candidate) => candidate.type === restoreStoredSessions.type)).toEqual(
      [],
    );
    expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(false);
  });

  it('surfaces a daemon dismiss-questions failure as an error toast and rejects', async () => {
    mocks.dismissQuestions.mockResolvedValue({ success: false, error: 'dismiss rejected' });
    const { channel, task } = start();
    const action = agentSessionDismissQuestionsRequested(A1, WS, 'msg-q1');
    channel.put(action);

    await expect(action.promise).rejects.toThrow('dismiss rejected');
    expect(mocks.dismissQuestions).toHaveBeenCalledWith({
      agentId: A1,
      workspaceId: WS,
      messageId: 'msg-q1',
    });
    expect(mocks.error).toHaveBeenCalledWith('dismiss rejected');
    await stop(task);
  });

  it('surfaces a dismiss-questions RPC error as an error toast and rejects', async () => {
    mocks.dismissQuestions.mockRejectedValue(new Error('socket closed'));
    const { channel, task } = start();
    const action = agentSessionDismissQuestionsRequested(A1, WS, 'msg-q1');
    channel.put(action);

    await expect(action.promise).rejects.toThrow('socket closed');
    expect(mocks.error).toHaveBeenCalledWith('socket closed');
    await stop(task);
  });

  it('shows no error toast when dismiss-questions succeeds', async () => {
    mocks.dismissQuestions.mockResolvedValue({ success: true });
    const { channel, task } = start();
    const action = agentSessionDismissQuestionsRequested(A1, WS, 'msg-q1');
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.error).not.toHaveBeenCalled();
    await stop(task);
  });

  it('resolveProposal success reconciles lifecycle state and resolves without a toast', async () => {
    mocks.resolveProposal.mockResolvedValue({ success: true });
    const { channel, dispatched, task } = start();
    const action = agentProposalResolveRequested(A1, WS, {
      proposalId: 'toolu-1',
      outcome: 'dismissed',
    });
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.resolveProposal).toHaveBeenCalledExactlyOnceWith({
      agentId: A1,
      workspaceId: WS,
      proposalId: 'toolu-1',
      outcome: 'dismissed',
    });
    const reconciled = dispatched.filter(
      (candidate) => candidate.type === proposalResolutionReconciled.type,
    );
    expect(reconciled).toHaveLength(1);
    // Reconciled under the agent-scoped key: daemon ids fall back to
    // preview.title, which can collide across agents.
    expect(reconciled[0].payload[0]).toMatchObject({
      proposalId: agentScopedProposalKey(A1, 'toolu-1'),
      outcome: 'dismissed',
    });
    expect(mocks.error).not.toHaveBeenCalled();
    await stop(task);
  });

  it('resolveProposal forwards detail on applied outcomes', async () => {
    mocks.resolveProposal.mockResolvedValue({ success: true });
    const { channel, task } = start();
    const action = agentProposalResolveRequested(A1, WS, {
      proposalId: 'toolu-2',
      outcome: 'applied',
      detail: 'created workspace ws-new',
    });
    channel.put(action);

    await expect(action.promise).resolves.toBeUndefined();
    expect(mocks.resolveProposal).toHaveBeenCalledExactlyOnceWith({
      agentId: A1,
      workspaceId: WS,
      proposalId: 'toolu-2',
      outcome: 'applied',
      detail: 'created workspace ws-new',
    });
    await stop(task);
  });

  it('surfaces a resolveProposal failure as an error toast, rejects, and does NOT reconcile', async () => {
    mocks.resolveProposal.mockResolvedValue({ success: false, error: 'resolve rejected' });
    const { channel, dispatched, task } = start();
    const action = agentProposalResolveRequested(A1, WS, {
      proposalId: 'toolu-1',
      outcome: 'dismissed',
    });
    channel.put(action);

    await expect(action.promise).rejects.toThrow('resolve rejected');
    expect(mocks.error).toHaveBeenCalledWith('resolve rejected');
    expect(
      dispatched.filter((candidate) => candidate.type === proposalResolutionReconciled.type),
    ).toHaveLength(0);
    await stop(task);
  });

  it('surfaces a resolveProposal RPC error as an error toast and rejects', async () => {
    mocks.resolveProposal.mockRejectedValue(new Error('socket closed'));
    const { channel, dispatched, task } = start();
    const action = agentProposalResolveRequested(A1, WS, {
      proposalId: 'toolu-1',
      outcome: 'applied',
    });
    channel.put(action);

    await expect(action.promise).rejects.toThrow('socket closed');
    expect(mocks.error).toHaveBeenCalledWith('socket closed');
    expect(
      dispatched.filter((candidate) => candidate.type === proposalResolutionReconciled.type),
    ).toHaveLength(0);
    await stop(task);
  });

  it('sends agent.delete with undoDelayMs immediately and undo issues the race-safe cancelDelete', async () => {
    mocks.deleteAgent.mockResolvedValue({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: true });
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1, 'Agent');
    channel.put(deletion);
    await expect(deletion.promise).resolves.toEqual(session());
    expect(mocks.deleteAgent).toHaveBeenCalledExactlyOnceWith(A1, WS, { undoDelayMs: 15_000 });
    expect(dispatched).toContainEqual(removeWatchedAgent(WS, A1));
    await vi.waitFor(() =>
      expect(mocks.warning).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        expect.objectContaining({
          duration: 15_000,
          class: expect.stringContaining(TOAST_COUNTDOWN_CLASS),
          style: expect.stringContaining('--toast-countdown-duration: 15000ms'),
        }),
      ),
    );

    const undo = undoAgentDeletionRequested(WS, A1);
    channel.put(undo);
    await expect(undo.promise).resolves.toBe(true);
    expect(mocks.cancelDelete).toHaveBeenCalledExactlyOnceWith(A1, WS);
    expect(dispatched).toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    expect(listPendingAgentDeletions()).toEqual([]);
    await stop(task);
  });

  it('does not resurrect the agent when cancelDelete reports the deletion already committed', async () => {
    mocks.deleteAgent.mockResolvedValue({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: false });
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);
    await deletion.promise;
    await settle();

    const undo = undoAgentDeletionRequested(WS, A1);
    channel.put(undo);
    await expect(undo.promise).resolves.toBe(false);
    expect(mocks.error).toHaveBeenCalled();
    expect(dispatched).not.toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    expect(listPendingAgentDeletions()).toHaveLength(1);
    await stop(task);
  });

  it('restores the session and rejects when the scheduled delete fails on the wire', async () => {
    mocks.deleteAgent.mockResolvedValue({ success: false, error: 'delete rejected' });
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);

    await expect(deletion.promise).rejects.toThrow('delete rejected');
    expect(dispatched).toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    expect(mocks.error).toHaveBeenCalledWith('delete rejected');
    expect(listPendingAgentDeletions()).toEqual([]);
    await stop(task);
  });

  it('refuses the delete in a guest window before hiding the session or sending anything', async () => {
    mocks.deleteAgent.mockResolvedValue({ success: true, scheduled: true, deleteAt: 'x' });
    const { channel, dispatched, task } = start(undefined, { guest: true });
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);

    await expect(deletion.promise).rejects.toThrow("You can't delete agents in this workspace");
    expect(mocks.deleteAgent).not.toHaveBeenCalled();
    expect(mocks.error).toHaveBeenCalledWith("You can't delete agents in this workspace");
    expect(mocks.warning).not.toHaveBeenCalled();
    expect(dispatched).not.toContainEqual(removeSession(A1));
    expect(listPendingAgentDeletions()).toEqual([]);
    await stop(task);
  });

  it('renders the not-permitted sentence when the daemon refuses the delete with -32003', async () => {
    mocks.deleteAgent.mockResolvedValue({ success: false, forbidden: true, error: 'Forbidden' });
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);

    await expect(deletion.promise).rejects.toThrow("You can't delete agents in this workspace");
    expect(dispatched).toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    expect(mocks.error).toHaveBeenCalledWith("You can't delete agents in this workspace");
    expect(listPendingAgentDeletions()).toEqual([]);
    await stop(task);
  });

  describe('stored-snapshot restores round-trip FE-owned fields', () => {
    const FE_OWNED: Required<FeOwnedSessionState> = {
      tailCapPruned: true,
      liveTurnOpen: true,
      liveTurnOpenedAt: '2026-01-02T00:00:00.000Z',
      processQueueHint: { waiting: true, used: 3, cap: 3, reason: 'slots' },
    };
    const policyKeys = Object.keys(FE_OWNED_FIELD_POLICY) as Array<keyof FeOwnedSessionState>;
    const storedSession = (): StoredAgentSession =>
      ({ ...session(), isActive: true, isResponding: true, ...FE_OWNED }) as StoredAgentSession;

    const restoresOf = (dispatched: any[]) =>
      dispatched.filter((candidate) => candidate.type === restoreStoredSessions.type);
    const patchesOf = (dispatched: any[]) =>
      dispatched.filter((candidate) => candidate.type === updateSession.type);

    /** Apply the saga's restore dispatch to an empty slice, as the store would after softHide. */
    const reduceRestore = (dispatched: any[]) => {
      const restore = dispatched.find((candidate) => candidate.type === restoreStoredSessions.type);
      expect(restore).toBeDefined();
      expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(
        false,
      );
      return agentSessionReducer(agentSessionInitialState, restore).byAgentId[A1];
    };

    it('every policy key is exercised by the fixture', () => {
      expect(Object.keys(FE_OWNED).sort()).toEqual([...policyKeys].sort());
    });

    it('undo after a scheduled delete reinstates the snapshot with every FE-owned field', async () => {
      mocks.deleteAgent.mockResolvedValue({
        success: true,
        scheduled: true,
        deleteAt: '2026-08-11T00:00:15.000Z',
      });
      mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: true });
      const { channel, dispatched, task } = start({ [A1]: storedSession() });
      const deletion = deleteAgentWithUndoRequested(WS, A1, 'Agent');
      channel.put(deletion);
      await deletion.promise;
      await settle();

      const undo = undoAgentDeletionRequested(WS, A1);
      channel.put(undo);
      await expect(undo.promise).resolves.toBe(true);
      const restored = reduceRestore(dispatched);
      for (const key of policyKeys) {
        expect(restored[key], key).toEqual(FE_OWNED[key]);
      }
      await stop(task);
    });

    it('a scheduled delete failing on the wire reinstates the snapshot with every FE-owned field', async () => {
      mocks.deleteAgent.mockResolvedValue({ success: false, error: 'delete rejected' });
      const { channel, dispatched, task } = start({ [A1]: storedSession() });
      const deletion = deleteAgentWithUndoRequested(WS, A1);
      channel.put(deletion);

      await expect(deletion.promise).rejects.toThrow('delete rejected');
      const restored = reduceRestore(dispatched);
      for (const key of policyKeys) {
        expect(restored[key], key).toEqual(FE_OWNED[key]);
      }
      await stop(task);
    });

    describe('activation bookkeeping patches the stored row instead of re-upserting it', () => {
      /** Fold every dispatched action through the slice, seeded with the stored row. */
      const reduceAll = (dispatched: any[]) => {
        const seeded = agentSessionReducer(
          agentSessionInitialState,
          restoreStoredSessions([storedSession()]),
        );
        return dispatched.reduce(agentSessionReducer, seeded).byAgentId[A1];
      };
      const expectStoredWritesOnly = (dispatched: any[]) => {
        expect(dispatched.some((candidate) => candidate.type === bulkUpsertSessions.type)).toBe(
          false,
        );
        expect(dispatched.some((candidate) => candidate.type === upsertSession.type)).toBe(false);
      };
      const expectFeOwnedIntact = (row: StoredAgentSession) => {
        for (const key of policyKeys) {
          expect(row[key], key).toEqual(FE_OWNED[key]);
        }
      };

      it('start + no-fetched-session fallback keep every FE-owned field', async () => {
        const existing = { ...storedSession(), status: AgentStatus.Pending };
        mocks.get.mockResolvedValue(null);
        const { channel, dispatched, task } = start({ [A1]: existing }, { live: true });
        const action = activateAgentRequested(WS, A1);
        channel.put(action);

        await expect(action.promise).resolves.toEqual(
          expect.objectContaining({ id: A1, activationState: 'active', ...FE_OWNED }),
        );
        expectStoredWritesOnly(dispatched);
        expect(restoresOf(dispatched)).toEqual([]);
        const [activating, activated] = patchesOf(dispatched).map((r) => r.payload[1]);
        expect(activating).toEqual(
          expect.objectContaining({ activationState: 'activating', activationAttempts: 1 }),
        );
        expect(activated).toEqual(
          expect.objectContaining({ activationState: 'active', status: AgentStatus.Active }),
        );
        const row = reduceAll(dispatched);
        expect(row.activationState).toBe('active');
        expectFeOwnedIntact(row);
        await stop(task);
      });

      it('start + error keep every FE-owned field', async () => {
        const existing = { ...storedSession(), status: AgentStatus.Pending };
        mocks.get.mockRejectedValue(new Error('activation failed'));
        const { channel, dispatched, task } = start({ [A1]: existing });
        const action = activateAgentRequested(WS, A1);
        channel.put(action);

        await expect(action.promise).rejects.toThrow('activation failed');
        expectStoredWritesOnly(dispatched);
        const row = reduceAll(dispatched);
        expect(row).toEqual(
          expect.objectContaining({
            activationState: 'error',
            lastActivationError: 'activation failed',
          }),
        );
        expectFeOwnedIntact(row);
        await stop(task);
      });

      it('a fetched daemon snapshot goes through the wire upsert without FE-owned keys', async () => {
        const existing = { ...storedSession(), status: AgentStatus.Pending };
        mocks.get.mockResolvedValue(session(A1, { messages: [] }));
        const { channel, dispatched, task } = start({ [A1]: existing });
        const action = activateAgentRequested(WS, A1);
        channel.put(action);

        await expect(action.promise).resolves.toEqual(
          expect.objectContaining({ id: A1, activationState: 'active' }),
        );
        const [activating] = patchesOf(dispatched).map((r) => r.payload[1]);
        expect(activating).toEqual(expect.objectContaining({ activationState: 'activating' }));
        const wire = dispatched.find((candidate) => candidate.type === bulkUpsertSessions.type);
        expect(wire.payload[0][0]).toEqual(expect.objectContaining({ activationState: 'active' }));
        for (const key of policyKeys) {
          expect(wire.payload[0][0], key).not.toHaveProperty(key);
        }
        await stop(task);
      });

      describe('a live update landing while agent.get is pending survives the settle', () => {
        // Reviewer's A/B probe on PR #2448: the pre-request row has none of the
        // FE-owned fields; the row is replaced mid-read (as the event fold does)
        // with all of them plus streaming/processing set. The bookkeeping write
        // that settles the activation must patch THAT row, not re-restore the
        // stale pre-request snapshot.
        const LIVE = { ...FE_OWNED, isStreaming: true, isProcessing: true };
        const pendingRead = () => {
          let resolve!: (value: AgentSession | null) => void;
          let reject!: (error: Error) => void;
          mocks.get.mockReturnValue(
            new Promise<AgentSession | null>((res, rej) => {
              resolve = res;
              reject = rej;
            }),
          );
          return { resolve: (value: AgentSession | null) => resolve(value), reject };
        };
        const startWithLiveUpdate = async () => {
          const seed = session(A1, { backendSessionId: null, status: AgentStatus.Pending });
          const read = pendingRead();
          const harness = start({ [A1]: seed }, { live: true });
          const action = activateAgentRequested(WS, A1);
          harness.channel.put(action);
          await settle();
          expect(mocks.get).toHaveBeenCalledWith(A1, WS);
          const current = harness.getState().agentSessions.byAgentId[A1];
          expect(current.activationState).toBe('activating');
          harness.dispatch(restoreStoredSessions([{ ...current, ...LIVE } as StoredAgentSession]));
          return { ...harness, action, read };
        };
        const expectLiveIntact = (row: StoredAgentSession) => {
          expectFeOwnedIntact(row);
          expect(row.isStreaming).toBe(true);
          expect(row.isProcessing).toBe(true);
        };

        it('read resolves null', async () => {
          const { action, read, getState, task } = await startWithLiveUpdate();
          read.resolve(null);

          await expect(action.promise).resolves.toEqual(
            expect.objectContaining({ id: A1, activationState: 'active', ...LIVE }),
          );
          const row = getState().agentSessions.byAgentId[A1];
          expect(row.activationState).toBe('active');
          expectLiveIntact(row);
          await stop(task);
        });

        it('read rejects', async () => {
          const { action, read, getState, task } = await startWithLiveUpdate();
          read.reject(new Error('activation failed'));

          await expect(action.promise).rejects.toThrow('activation failed');
          const row = getState().agentSessions.byAgentId[A1];
          expect(row).toEqual(
            expect.objectContaining({
              activationState: 'error',
              lastActivationError: 'activation failed',
            }),
          );
          expectLiveIntact(row);
          await stop(task);
        });

        it('row removed mid-read settles null without resurrecting it', async () => {
          const { action, read, getState, dispatch, dispatched, task } =
            await startWithLiveUpdate();
          dispatch(removeSession(A1));
          read.resolve(null);

          await expect(action.promise).resolves.toBeNull();
          expect(getState().agentSessions.byAgentId[A1]).toBeUndefined();
          expect(restoresOf(dispatched)).toHaveLength(1);
          await stop(task);
        });
      });
    });

    describe('workspace membership is re-registered on restore', () => {
      const membershipAfter = (dispatched: any[]) => {
        const seeded = workspaceAgentsReducer(
          workspaceAgentsInitialState,
          upsertSession(session()),
        );
        return dispatched.reduce(workspaceAgentsReducer, seeded).byWorkspaceId[WS];
      };

      it('through a scheduled delete that fails on the wire', async () => {
        mocks.deleteAgent.mockResolvedValue({ success: false, error: 'delete rejected' });
        const { channel, dispatched, task } = start({ [A1]: storedSession() });
        const deletion = deleteAgentWithUndoRequested(WS, A1);
        channel.put(deletion);

        await expect(deletion.promise).rejects.toThrow('delete rejected');
        const membership = membershipAfter(dispatched);
        expect(membership.agentIds).toEqual([A1]);
        expect(membership.foregroundAgentIds).toEqual([A1]);
        await stop(task);
      });

      it('through undo after a scheduled delete', async () => {
        mocks.deleteAgent.mockResolvedValue({
          success: true,
          scheduled: true,
          deleteAt: '2026-08-11T00:00:15.000Z',
        });
        mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: true });
        const { channel, dispatched, task } = start({ [A1]: storedSession() });
        const deletion = deleteAgentWithUndoRequested(WS, A1, 'Agent');
        channel.put(deletion);
        await deletion.promise;
        await settle();
        expect(membershipAfter(dispatched).agentIds).toEqual([]);

        const undo = undoAgentDeletionRequested(WS, A1);
        channel.put(undo);
        await expect(undo.promise).resolves.toBe(true);
        const membership = membershipAfter(dispatched);
        expect(membership.agentIds).toEqual([A1]);
        expect(membership.foregroundAgentIds).toEqual([A1]);
        await stop(task);
      });

      it('does not re-register membership for an immediate delete cancelled mid-flight', async () => {
        mocks.deleteAgent.mockReturnValue(new Promise(() => {}));
        const { channel, dispatched, task } = start({ [A1]: storedSession() });
        const action = deleteAgentSessionRequested(WS, A1);
        channel.put(action);
        await settle();
        expect(membershipAfter(dispatched).agentIds).toEqual([]);

        await stop(task);
        await expect(action.promise).rejects.toThrow();
        expect(restoresOf(dispatched)).toHaveLength(0);
        expect(membershipAfter(dispatched).agentIds).toEqual([]);
      });
    });
  });

  it('refetches subscription entries when immediate delete restores on daemon failure', async () => {
    mocks.deleteAgent.mockResolvedValue({ success: false, error: 'delete rejected' });
    const { channel, dispatched, task } = start();
    const action = deleteAgentSessionRequested(WS, A1);
    channel.put(action);

    await expect(action.promise).rejects.toThrow('delete rejected');
    expect(dispatched).toContainEqual(removeWatchedAgent(WS, A1));
    expect(dispatched).toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    await stop(task);
  });

  it('keeps the tombstone through the grace window and clears it afterwards', async () => {
    mocks.deleteAgent.mockResolvedValue({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    const { channel, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);
    await deletion.promise;

    await vi.advanceTimersByTimeAsync(15_000);
    // The daemon has committed; the tombstone still guards stale refetches.
    expect(listPendingAgentDeletions()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(AGENT_DELETION_TOMBSTONE_TTL_MS);
    expect(listPendingAgentDeletions()).toEqual([]);
    // No FE-side commit: exactly the one scheduling wire call was made.
    expect(mocks.deleteAgent).toHaveBeenCalledTimes(1);
    await stop(task);
  });

  it('does not resurrect the agent when the cancelDelete RPC itself fails', async () => {
    mocks.deleteAgent.mockResolvedValue({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    mocks.cancelDelete.mockRejectedValue(new Error('daemon offline'));
    const { channel, dispatched, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);
    await deletion.promise;
    await settle();

    const undo = undoAgentDeletionRequested(WS, A1);
    channel.put(undo);
    await expect(undo.promise).resolves.toBe(false);
    expect(mocks.error).toHaveBeenCalled();
    expect(dispatched).not.toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
    await stop(task);
  });

  it('leaves the daemon-owned deletion pending when the saga is cancelled mid-window', async () => {
    mocks.deleteAgent.mockResolvedValue({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    const { channel, task } = start();
    const deletion = deleteAgentWithUndoRequested(WS, A1);
    channel.put(deletion);
    await deletion.promise;
    task.cancel();
    await task.toPromise();

    // No FE-side flush: the daemon owns the commit. The tombstone survives
    // teardown (detached clearer) and lifts after the grace window.
    expect(mocks.deleteAgent).toHaveBeenCalledTimes(1);
    expect(listPendingAgentDeletions()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(15_000 + AGENT_DELETION_TOMBSTONE_TTL_MS);
    expect(listPendingAgentDeletions()).toEqual([]);
  });

  describe('bulk list actions', () => {
    const A2 = 'agent-2';
    const scheduled = {
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    } as const;

    it('retires every agent and reports refusals in one error toast', async () => {
      mocks.retire.mockImplementation(async (agentId: string) =>
        agentId === A1
          ? { success: true, retiredAt: '2026-09-28T08:00:00Z' }
          : { success: false, error: 'cannot retire: last agent' },
      );
      const { channel, dispatched, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(retireAgentsRequested(WS, [A1, A2]));
      await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());
      expect(mocks.retire).toHaveBeenCalledTimes(2);
      expect(mocks.retire).toHaveBeenCalledWith(A1, WS);
      expect(mocks.retire).toHaveBeenCalledWith(A2, WS);
      expect(mocks.error).toHaveBeenCalledExactlyOnceWith('cannot retire: last agent');
      const patches = dispatched.filter((candidate) => candidate.type === updateSession.type);
      expect(patches.map((patch) => patch.payload)).toEqual([
        [A1, { retiredAt: '2026-09-28T08:00:00Z' }],
      ]);
      await stop(task);
    });

    it('shows no error toast when every retirement succeeds', async () => {
      mocks.retire.mockResolvedValue({ success: true, retiredAt: '2026-09-28T08:00:00Z' });
      const { channel, dispatched, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(retireAgentsRequested(WS, [A1, A2]));
      await vi.waitFor(() =>
        expect(dispatched.filter((a) => a.type === updateSession.type)).toHaveLength(2),
      );
      await settle();
      expect(mocks.error).not.toHaveBeenCalled();
      await stop(task);
    });

    it('deletes several agents in one grace window with a single Undo toast', async () => {
      mocks.deleteAgent.mockResolvedValue(scheduled);
      const { channel, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(
        deleteAgentsWithUndoRequested(WS, [
          { agentId: A1, name: 'First' },
          { agentId: A2, name: 'Second' },
        ]),
      );
      await vi.waitFor(() => expect(mocks.warning).toHaveBeenCalled());
      await settle();
      expect(mocks.deleteAgent).toHaveBeenCalledTimes(2);
      expect(mocks.deleteAgent).toHaveBeenCalledWith(A1, WS, { undoDelayMs: 15_000 });
      expect(mocks.deleteAgent).toHaveBeenCalledWith(A2, WS, { undoDelayMs: 15_000 });
      expect(mocks.warning).toHaveBeenCalledTimes(1);
      expect(mocks.warning.mock.calls[0][1]).toMatchObject({
        duration: 15_000,
        action: { onClick: expect.any(Function) },
      });
      expect(
        listPendingAgentDeletions()
          .map((entry) => entry.agentId)
          .sort(),
      ).toEqual([A1, A2]);
      await stop(task);
    });

    it('falls back to the single-agent Undo toast when only one delete was scheduled', async () => {
      mocks.deleteAgent.mockImplementation(async (agentId: string) =>
        agentId === A1 ? scheduled : { success: false, error: 'delete rejected' },
      );
      const { channel, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(
        deleteAgentsWithUndoRequested(WS, [
          { agentId: A1, name: 'First' },
          { agentId: A2, name: 'Second' },
        ]),
      );
      await vi.waitFor(() => expect(mocks.warning).toHaveBeenCalled());
      await settle();
      expect(mocks.warning).toHaveBeenCalledTimes(1);
      expect(mocks.error).toHaveBeenCalledWith('delete rejected');
      expect(listPendingAgentDeletions().map((entry) => entry.agentId)).toEqual([A1]);
      await stop(task);
    });

    it('undoes several deletions and reports failures in one error toast', async () => {
      mocks.deleteAgent.mockResolvedValue(scheduled);
      mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: false });
      const { channel, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(deleteAgentsWithUndoRequested(WS, [{ agentId: A1 }, { agentId: A2 }]));
      await vi.waitFor(() => expect(listPendingAgentDeletions()).toHaveLength(2));
      await settle();
      channel.put(undoAgentDeletionsRequested(WS, [A1, A2]));
      await vi.waitFor(() => expect(mocks.cancelDelete).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(mocks.error).toHaveBeenCalled());
      await settle();
      expect(mocks.error).toHaveBeenCalledTimes(1);
      expect(listPendingAgentDeletions()).toHaveLength(2);
      await stop(task);
    });

    it('restores every deletion on a bulk undo without an error toast', async () => {
      mocks.deleteAgent.mockResolvedValue(scheduled);
      mocks.cancelDelete.mockResolvedValue({ success: true, cancelled: true });
      const { channel, dispatched, task } = start({ [A1]: session(), [A2]: session(A2) });
      channel.put(deleteAgentsWithUndoRequested(WS, [{ agentId: A1 }, { agentId: A2 }]));
      await vi.waitFor(() => expect(listPendingAgentDeletions()).toHaveLength(2));
      await settle();
      channel.put(undoAgentDeletionsRequested(WS, [A1, A2]));
      await vi.waitFor(() => expect(listPendingAgentDeletions()).toEqual([]));
      expect(dispatched).toContainEqual(refreshWorkspaceSubscriptionEntriesRequested(WS));
      expect(mocks.error).not.toHaveBeenCalled();
      await stop(task);
    });
  });
});
