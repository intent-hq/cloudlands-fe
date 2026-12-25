/**
 * @vitest-environment jsdom
 *
 * Written before the saga. Ways automatic approval can go wrong:
 * 1. It approves while the switch is off, or forgets the choice after a restart
 *    or in the window of another machine.
 * 2. It approves a call that is not a plain message: another method, one call
 *    of a batch, or a message that also sets the agent's model or adds files.
 * 3. It approves for an agent that is not an Assistant chat.
 * 4. It approves an old card that the user left waiting.
 * 5. It approves before the card or its body is available, or never after.
 * 6. It repeats an approval, also after a failure.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ backendRequest: vi.fn() }));
vi.mock('$lib/client/live/backend-transport', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  backendRequest: mocks.backendRequest,
}));

import { AgentStatus, type AgentMessage } from '$shared/types';
import { AgentId, CHIEF_WORKSPACE_ID, WorkspaceId } from '$shared/types/branded-ids';
import type { RpcCallProposal } from '$shared/types/proposal';
import { store } from '$store/renderer/store';
import {
  bulkUpsertSessions,
  updateSession,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { connectionsListReceived } from '$store/renderer/slices/connections/connections-slice';
import {
  AUTO_APPROVE_AGENT_MESSAGES_KEY,
  setAutoApproveAgentMessages,
} from '../agent-message-approval-slice';
import { agentMessageApprovalSaga } from './agent-message-approval-saga';

const MESSAGE = {
  method: 'agent.sendMessage',
  params: { workspaceId: 'work', agentId: 'worker', content: 'Fix the build.' },
};
type Call = { method: string; params: unknown };

function carryingMessage(proposalId: string, calls: Call[], ageMs = 0): AgentMessage {
  const proposal: RpcCallProposal = {
    kind: 'rpc-call',
    applyToolCallId: proposalId,
    preview: { title: 'Message the agent' },
    payload: {
      operation: 'rpc.call',
      proposalId,
      calls: calls.map((call, index) => ({
        ...call,
        index,
        backend: { id: 'office', name: 'Office' },
      })),
    },
  };
  return {
    id: `message-${proposalId}`,
    role: 'assistant',
    timestamp: new Date(Date.now() - ageMs).toISOString(),
    // The block the daemon stores for a card that a tool result carried.
    contentBlocks: [{ type: 'proposal', ...proposal, proposal }],
  } as unknown as AgentMessage;
}

function session(agentId: string, workspaceId: string, messages: AgentMessage[] = []) {
  const now = new Date().toISOString();
  store.dispatch(
    bulkUpsertSessions([
      {
        id: AgentId(agentId),
        workspaceId: WorkspaceId(workspaceId),
        backendSessionId: null,
        name: agentId,
        status: AgentStatus.Active,
        messages,
        createdAt: now,
        updatedAt: now,
      },
    ]),
  );
}

function pend(agentId: string, proposalId: string) {
  const value = [{ proposalId, messageId: `message-${proposalId}` }];
  store.dispatch(
    updateSession(agentId, { metadataPatch: { pendingProposals: { op: 'set', value } } }),
  );
}

const machine = (windowBackendId: string) =>
  store.dispatch(
    connectionsListReceived({
      connections: [],
      activeId: windowBackendId,
      windowBackendId,
    } as unknown as Parameters<typeof connectionsListReceived>[0]),
  );

const approvals = () =>
  mocks.backendRequest.mock.calls
    .filter(([method]) => method === 'agent.resolveRpcProposal')
    .map(([, params]) => params);
const approval = (proposalId: string, agentId = 'assistant') => ({
  workspaceId: CHIEF_WORKSPACE_ID,
  agentId,
  proposalId,
  decision: 'approve',
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('automatic approval of messages to agents', () => {
  let disposeStore: () => void;
  let stop: () => void;

  beforeEach(() => {
    localStorage.clear();
    mocks.backendRequest.mockReset().mockResolvedValue({ outcome: 'applied', items: [] });
    disposeStore = store.init();
    stop = store.runSaga(agentMessageApprovalSaga);
  });
  afterEach(() => {
    stop();
    disposeStore();
  });

  it('approves a new message card once', async () => {
    store.dispatch(setAutoApproveAgentMessages(true));
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE, MESSAGE])]);
    pend('assistant', 'rpc-1');
    await vi.waitFor(() => expect(approvals()).toEqual([approval('rpc-1')]));
    pend('assistant', 'rpc-1');
    await settle();
    expect(approvals()).toHaveLength(1);
    expect(store.state.proposalLifecycle['assistant::rpc-1']?.status).toBe('applied');
  });

  it('waits for the card body', async () => {
    store.dispatch(setAutoApproveAgentMessages(true));
    session('assistant', CHIEF_WORKSPACE_ID);
    pend('assistant', 'rpc-1');
    await settle();
    expect(approvals()).toEqual([]);
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE])]);
    pend('assistant', 'rpc-1');
    await vi.waitFor(() => expect(approvals()).toEqual([approval('rpc-1')]));
  });

  it('leaves every card to the user while it is off', async () => {
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE])]);
    pend('assistant', 'rpc-1');
    await settle();
    expect(approvals()).toEqual([]);
  });

  it.each<[string, Call[]]>([
    ['another method', [{ method: 'workspace.delete', params: { workspaceId: 'work' } }]],
    ['a batch with another method', [MESSAGE, { method: 'agent.delete', params: {} }]],
    [
      'a message that changes the model',
      [{ ...MESSAGE, params: { ...MESSAGE.params, model: 'other' } }],
    ],
    [
      'a message with a file',
      [{ ...MESSAGE, params: { ...MESSAGE.params, fileBlocks: [{ attachmentId: 'a' }] } }],
    ],
    ['a message without text', [{ ...MESSAGE, params: { agentId: 'worker' } }]],
    ['no calls', []],
  ])('leaves %s to the user', async (_name, calls) => {
    store.dispatch(setAutoApproveAgentMessages(true));
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', calls)]);
    pend('assistant', 'rpc-1');
    await settle();
    expect(approvals()).toEqual([]);
  });

  it('leaves an old card and a workspace agent to the user', async () => {
    store.dispatch(setAutoApproveAgentMessages(true));
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE], 3_600_000)]);
    pend('assistant', 'rpc-1');
    session('coordinator', 'work', [carryingMessage('rpc-2', [MESSAGE])]);
    pend('coordinator', 'rpc-2');
    await settle();
    expect(approvals()).toEqual([]);
  });

  it('does not repeat a failed approval', async () => {
    mocks.backendRequest.mockRejectedValue(new Error('offline'));
    store.dispatch(setAutoApproveAgentMessages(true));
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE])]);
    pend('assistant', 'rpc-1');
    await vi.waitFor(() => expect(approvals()).toHaveLength(1));
    pend('assistant', 'rpc-1');
    await settle();
    expect(approvals()).toHaveLength(1);
    expect(store.state.proposalLifecycle['assistant::rpc-1']?.status).not.toBe('applied');
  });

  it('keeps the choice after a restart, in the window of any machine', async () => {
    store.dispatch(setAutoApproveAgentMessages(true));
    await settle();
    stop();
    disposeStore();
    disposeStore = store.init();
    machine('office');
    stop = store.runSaga(agentMessageApprovalSaga);
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE])]);
    pend('assistant', 'rpc-1');
    await vi.waitFor(() => expect(approvals()).toEqual([approval('rpc-1')]));
  });

  it('follows a change made in another window', async () => {
    const change = (newValue: string) => {
      const key = AUTO_APPROVE_AGENT_MESSAGES_KEY;
      localStorage.setItem(key, newValue);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
    };
    change('true');
    session('assistant', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-1', [MESSAGE])]);
    pend('assistant', 'rpc-1');
    await vi.waitFor(() => expect(approvals()).toEqual([approval('rpc-1')]));
    change('false');
    session('second', CHIEF_WORKSPACE_ID, [carryingMessage('rpc-2', [MESSAGE])]);
    pend('second', 'rpc-2');
    await settle();
    expect(approvals()).toHaveLength(1);
  });
});
