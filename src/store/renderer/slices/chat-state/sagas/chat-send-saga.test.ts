import { benchInstallation } from '$shared/bench-installation.fixture';
import { setInstalledViews } from '$shared/desktop-views';
import { CHIEF_WORKSPACE_ID } from '$shared/types/branded-ids';
import { m } from '$shared/paraglide/messages.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runSaga, stdChannel } from 'redux-saga';
import { createCollection, getItem } from '@themislib/themis/utils/collections/collection-utils';
import { withLegacyPrincipal } from '../../../../../test/fixtures/principal-state';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  queue: vi.fn(),
  hydrateQueue: vi.fn(async () => undefined),
  sendQueuedNow: vi.fn(),
  sendQueuedMessagesNow: vi.fn(),
  removeQueued: vi.fn(),
  editQueued: vi.fn(),
  stop: vi.fn(),
  rename: vi.fn(),
  toastInfo: vi.fn(),
  toastError: vi.fn(),
  // Retry-on-another-provider (#4455): the per-provider `models.list` catalog
  // and the live-session provider switch are the two daemon round-trips the
  // handler brackets; both are stubbed per-test.
  getModelsForProvider: vi.fn(),
  setModel: vi.fn(),
  // Daemon-side redrive (`agent.retry`) — the provider retry's fallback when
  // the failed turn has no renderer-side record to resend (wake-started
  // turns, or after a reload; intent-hq/intent#7226).
  agentRetry: vi.fn(),
  confirm: vi.fn(),
  prepareRetry: vi.fn(),
  // Image pre-upload (monorepo#3338): default maps each inline block to a
  // deterministic reference block; individual tests override to assert the
  // failure path.
  toImageReferenceBlocks: vi.fn(
    async (_wsId: string, blocks: Array<{ attachmentId?: string; mimeType?: string }>) =>
      blocks.map((block, i) => ({
        type: 'image' as const,
        attachmentId: block.attachmentId ?? `attach-${i}`,
        ...(block.mimeType ? { mimeType: block.mimeType } : {}),
      })),
  ),
}));
vi.mock('$features/agent/agent-send', () => ({ sendMessage: mocks.send }));
vi.mock('$lib/components/patterns/confirm', () => ({ confirm: mocks.confirm }));
// Pass-through by default; the global-store-backed helper is stubbed only
// where a test needs a fresh submission admission.
vi.mock('$features/agent/chat-submission-retry', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$features/agent/chat-submission-retry')>();
  mocks.prepareRetry.mockImplementation(actual.prepareSubmissionRetry);
  return { ...actual, prepareSubmissionRetry: mocks.prepareRetry };
});
vi.mock('$lib/components/patterns/notify', () => ({
  notify: { info: mocks.toastInfo, error: mocks.toastError },
}));
vi.mock('../../model/model-utils', () => ({
  getModelsForProviderForLoadingState: mocks.getModelsForProvider,
}));
vi.mock('$features/agent/agent.client', () => ({
  agentClient: { setModel: mocks.setModel },
}));
vi.mock('$lib/components/chat/input/image-attachment-placement', () => ({
  toImageReferenceBlocks: mocks.toImageReferenceBlocks,
}));
vi.mock('$lib/client', () => ({
  appClient: {
    agents: {
      queue: mocks.queue,
      sendQueuedNow: mocks.sendQueuedNow,
      sendQueuedMessagesNow: mocks.sendQueuedMessagesNow,
      removeQueued: mocks.removeQueued,
      editQueued: mocks.editQueued,
      stop: mocks.stop,
      rename: mocks.rename,
      retry: mocks.agentRetry,
    },
  },
}));
// Partial mock: the real seq counter drives the guard, but the reconciling
// hydrate is stubbed — the service dispatches to the configured appStore,
// which is not initialized under this runSaga harness. Its behavior is
// covered in agent-queue-read-service.test.ts / agent-send.test.ts.
vi.mock('$features/agent/agent-queue-read-service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$features/agent/agent-queue-read-service')>()),
  hydrateAgentQueue: mocks.hydrateQueue,
}));

import type { AgentSession, QueuedMessage, Workspace } from '$shared/types';
import { AgentStatus, WorkspaceStatusEnum } from '$shared/types';
import {
  agentSessionReducer,
  agentSessionRetryFromStalledRequested,
  agentSessionRetryLastMessageRequested,
  agentSessionRetryWithModelRequested,
  agentSessionRetryWithProviderRequested,
  agentSessionStopChatRequested,
  bulkUpsertSessions,
  initialState as sessionInitialState,
  updateSession,
} from '../../agent-session/agent-session-slice';
import {
  agentQueueReducer,
  initialState as queueInitialState,
  queuedMessageMutationRequested,
  replaceAgentQueue,
} from '../../agent-queue/agent-queue-slice';
import type { QueuedMessageMutationOperation } from '../../agent-queue/agent-queue-types';
import {
  __resetAgentQueueReadServiceForTests,
  noteAgentQueueEventSnapshotApplied,
} from '$features/agent/agent-queue-read-service';
import { initialState as workspaceInitialState } from '../../workspace/workspace-slice';
import {
  pendingScopeActivated,
  pendingSubmissionsReducer,
} from '../../pending-submissions/pending-submissions-slice';
import type {
  PendingSubmissionsState,
  SubmissionScope,
} from '../../pending-submissions/pending-submissions-types';
import { selectWorkspaceParticipationContext } from '../../workspace/workspace-selectors';
import {
  chatQueueProcessingReceived,
  chatQueuedRetryRecordSet,
  chatLastAttemptedMessageSet,
  chatSendFailed,
  chatReset,
  initialState as chatInitialState,
  chatStateReducer,
  refreshChatTranscriptRequested,
  sendMessage,
  streamActivityReceived,
  streamStatusReceived,
  transcriptHydrationFailed,
  transcriptHydrationStarted,
  transcriptHydrationSettled,
} from '../chat-state-slice';
import { selectChatError, selectChatLastAttemptedMessage } from '../chat-state-selectors';
import { selectAgentSession } from '../../agent-session/agent-session-selectors';
import { chatSendSaga } from './chat-send-saga';
import { admitChatMessage } from '$features/agent/chat-submission';

const WS = 'ws-send';
const AGENT = 'agent-send';
const OTHER_AGENT = 'agent-other';
let mutationSeq = 0;
function queuedMutation(
  messageId: string,
  operation: QueuedMessageMutationOperation,
  workspaceId = WS,
): ReturnType<typeof queuedMessageMutationRequested> {
  return queuedMessageMutationRequested({
    requestId: `request-${++mutationSeq}`,
    consumerId: 'panel-a',
    workspaceId,
    agentId: AGENT,
    messageId,
    operation,
  });
}
const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function session(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: AGENT,
    workspaceId: WS,
    backendSessionId: AGENT,
    name: 'Agent',
    status: AgentStatus.Idle,
    messages: [
      {
        id: 'seed',
        role: 'user',
        timestamp: '2026-01-01T00:00:00.000Z',
        contentBlocks: [{ type: 'text', text: 'seed' }],
      },
    ],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as AgentSession;
}

function harness(
  seedSession: AgentSession | AgentSession[] = session(),
  getStateError?: () => Error | undefined,
  workspaceRecord?: Workspace | null,
  /**
   * `model.providerDefaults` mirrored renderer-side — the user's configured
   * model per provider. Seeded here so the quota-retry pick can assert that a
   * user's own choice wins over the provider's advertised default.
   */
  providerModels: Record<string, string> = {},
  /** Agent steer inputs: `agentSteer: 1` on the hello and the ⌘Enter setting. */
  steer: { capability?: boolean; setting?: boolean; defaultSteer?: boolean } = {},
  bench = false,
) {
  const channel = stdChannel();
  const seedSessions = Array.isArray(seedSession) ? seedSession : [seedSession];
  let agentSessions = agentSessionReducer(sessionInitialState, bulkUpsertSessions(seedSessions));
  let chatState = chatInitialState;
  let agentQueue = queueInitialState;
  let pendingSubmissions: PendingSubmissionsState = { byAgentId: {} };
  const workspaceEntities =
    workspaceRecord === null
      ? []
      : [workspaceRecord ?? ({ id: WS, name: 'Workspace', path: '/repo' } as Workspace)];
  const workspace = {
    ...workspaceInitialState,
    workspaces: createCollection('id', workspaceEntities),
  };
  const state = () => {
    const base = withLegacyPrincipal({
      machineRail: { viewId: bench ? 'bench' : 'default' },
      agentSessions,
      chatState,
      agentQueue,
      pendingSubmissions,
      workspace,
      model: { providerModels },
      userPreferences: {
        forceSendSteers: steer.setting === true,
        steerByDefault: steer.defaultSteer ?? false,
      },
    } as never);
    if (!steer.capability) return base;
    const snapshot = base.principal.snapshot!;
    return {
      ...base,
      principal: {
        ...base.principal,
        snapshot: {
          ...snapshot,
          capabilities: { ...snapshot.capabilities, agentSteer: 1 as const },
        },
      },
    };
  };
  const dispatch = vi.fn((action) => {
    agentSessions = agentSessionReducer(agentSessions, action);
    chatState = chatStateReducer(chatState, action);
    agentQueue = agentQueueReducer(agentQueue, action);
    pendingSubmissions = pendingSubmissionsReducer(pendingSubmissions, action);
    return action;
  });
  const task = runSaga(
    {
      channel,
      dispatch,
      getState: () => {
        const error = getStateError?.();
        if (error) throw error;
        return state();
      },
    },
    chatSendSaga,
  );
  return {
    channel,
    dispatch,
    task,
    state,
    /** Dispatch a queued mutation through the reducer and the saga channel, as the store does. */
    request: (action: ReturnType<typeof queuedMessageMutationRequested>) => {
      agentQueue = agentQueueReducer(agentQueue, action);
      channel.put(action);
      return action;
    },
    outcome: async (action: ReturnType<typeof queuedMessageMutationRequested>) => {
      const id = action.payload[0].requestId;
      await vi.waitFor(() => expect(getItem(agentQueue.mutations, id)?.status).not.toBe('pending'));
      return getItem(agentQueue.mutations, id);
    },
    queue: () => agentQueue,
    setChat: (
      action:
        ReturnType<typeof chatLastAttemptedMessageSet> | ReturnType<typeof streamStatusReceived>,
    ) => {
      chatState = chatStateReducer(chatState, action);
    },
    settleTranscript: (agentId = AGENT) => {
      chatState = chatStateReducer(chatState, transcriptHydrationSettled(agentId));
    },
    hydration: (
      action:
        | ReturnType<typeof transcriptHydrationStarted>
        | ReturnType<typeof transcriptHydrationSettled>
        | ReturnType<typeof transcriptHydrationFailed>
        | ReturnType<typeof chatReset>,
    ) => {
      chatState = chatStateReducer(chatState, action);
      channel.put(action);
    },
  };
}

describe('chatSendSaga', () => {
  afterEach(() => {
    setInstalledViews([]);
    vi.clearAllMocks();
    __resetAgentQueueReadServiceForTests();
  });

  it.each(['failed', 'settled', 'reset'] as const)(
    'does not strand a first send when history hydration finishes %s during refresh dispatch',
    async (outcome) => {
      mocks.send.mockResolvedValue(undefined);
      const run = harness(session({ messages: [] }));
      run.hydration(transcriptHydrationStarted(AGENT));
      const dispatch = run.dispatch.getMockImplementation()!;
      run.dispatch.mockImplementation((action) => {
        const result = dispatch(action);
        if (action.type === refreshChatTranscriptRequested.type) {
          run.hydration(
            outcome === 'reset'
              ? chatReset(AGENT)
              : outcome === 'failed'
                ? transcriptHydrationFailed(AGENT)
                : transcriptHydrationSettled(AGENT),
          );
        }
        return result;
      });
      try {
        run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'First notch reply' }));
        if (outcome !== 'settled') {
          await vi.waitFor(() => expect(selectChatError.select(run.state(), AGENT)).toBeTruthy());
          expect(mocks.send).not.toHaveBeenCalled();
        } else {
          await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
          expect(mocks.send).toHaveBeenCalledWith(
            AGENT,
            'First notch reply',
            expect.objectContaining({ id: WS }),
            expect.any(Object),
          );
        }
      } finally {
        run.task.cancel();
        await run.task.toPromise();
      }
    },
  );

  it('rejects a pre-wire submission after history failure and releases the following send', async () => {
    mocks.send.mockResolvedValue(undefined);
    const run = harness(session({ messages: [] }), undefined, {
      id: WS,
      name: 'Workspace',
      path: '/repo',
      myRole: 'owner',
    } as Workspace);
    run.hydration(transcriptHydrationStarted(AGENT));
    const payload = { wsId: WS, text: 'First notch reply' };
    const admitted = admitChatMessage(
      {
        get state() {
          return run.state();
        },
        dispatch: run.dispatch,
      },
      AGENT,
      payload,
    );
    expect(admitted).not.toBeNull();
    try {
      run.channel.put(
        sendMessage(AGENT, {
          ...payload,
          submission: { scope: admitted!.scope, id: admitted!.submission.id },
        }),
      );
      await settle();
      expect(mocks.send).not.toHaveBeenCalled();
      run.hydration(transcriptHydrationFailed(OTHER_AGENT));
      await settle();
      expect(selectChatError.select(run.state(), AGENT)).toBeNull();
      run.hydration(transcriptHydrationFailed(AGENT));
      await vi.waitFor(() => expect(selectChatError.select(run.state(), AGENT)).toBeTruthy());
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.queue).not.toHaveBeenCalled();
      const entry = run.state().pendingSubmissions.byAgentId[AGENT]!;
      expect(getItem(entry.tombstones, admitted!.submission.id)?.reason).toBe('rejected');
      expect(getItem(entry.submissions, admitted!.submission.id)).toBeUndefined();
      expect(run.dispatch).toHaveBeenCalledWith(
        chatLastAttemptedMessageSet(AGENT, expect.objectContaining({ text: payload.text })),
      );
      run.settleTranscript();
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'Following reply' }));
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
      expect(mocks.send.mock.calls[0][1]).toBe('Following reply');
    } finally {
      run.task.cancel();
      await run.task.toPromise();
    }
  });

  it.each([
    { mode: 'text-only', text: 'hello', fileBlocks: undefined },
    {
      mode: 'attachment-only',
      text: '',
      fileBlocks: [
        {
          type: 'file' as const,
          attachmentId: 'att-uuid-1',
          fileName: 'dump.har',
          mimeType: 'application/json',
          size: 42,
        },
      ],
    },
    {
      mode: 'mixed',
      text: 'inspect this',
      fileBlocks: [
        {
          type: 'file' as const,
          attachmentId: 'att-uuid-1',
          fileName: 'dump.har',
          mimeType: 'application/json',
          size: 42,
        },
      ],
    },
  ])('accepts a $mode message', async ({ text, fileBlocks }) => {
    mocks.send.mockResolvedValue(undefined);
    const run = harness();
    run.channel.put(sendMessage(AGENT, { wsId: WS, text, fileBlocks }));
    await settle();

    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      text,
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ fileBlocks }),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('sends exact lifecycle options while processing same-agent work FIFO', async () => {
    let resolveFirst!: () => void;
    mocks.send
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          resolveFirst = resolve;
        }),
      )
      .mockResolvedValue(undefined);
    const run = harness();
    run.channel.put(
      sendMessage(AGENT, {
        wsId: WS,
        text: ' first ',
        userAppMessageId: 'app-message-first',
        forceSubmit: true,
        imageBlocks: [{ type: 'image', data: 'abc', mimeType: 'image/png' }],
        noteIds: ['note-1'],
      }),
    );
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'second', forceSubmit: true }));
    await settle();

    expect(mocks.send).toHaveBeenCalledTimes(1);
    // Inline image blocks are pre-uploaded and swapped to attachment
    // references before the wire call (monorepo#3338).
    expect(mocks.toImageReferenceBlocks).toHaveBeenCalledWith(WS, [
      { type: 'image', data: 'abc', mimeType: 'image/png' },
    ]);
    expect(mocks.send).toHaveBeenNthCalledWith(
      1,
      AGENT,
      'first',
      expect.objectContaining({ id: WS }),
      {
        imageBlocks: [{ type: 'image', attachmentId: 'attach-0', mimeType: 'image/png' }],
        noteIds: ['note-1'],
        userAppMessageId: 'app-message-first',
        priority: 'interrupt',
      },
    );
    resolveFirst();
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));
    expect(mocks.send).toHaveBeenNthCalledWith(
      2,
      AGENT,
      'second',
      expect.objectContaining({ id: WS }),
      { imageBlocks: undefined, noteIds: undefined, priority: 'interrupt' },
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  describe('agent steer (⌘Enter)', () => {
    const busy = (steerable: boolean | undefined) =>
      session({
        status: AgentStatus.Processing,
        ...(steerable === undefined ? {} : { steerable }),
      });
    it('steers an immediate submission with the new default', async () => {
      mocks.send.mockResolvedValue(undefined);
      const run = harness(
        busy(true),
        undefined,
        undefined,
        {},
        { capability: true, defaultSteer: true },
      );
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'follow up', forceSubmit: true }));
      await vi.waitFor(() =>
        expect(mocks.send.mock.calls[0]?.[3]).toMatchObject({ priority: 'steer' }),
      );
      run.task.cancel();
      await run.task.toPromise();
    });
    it.each([
      ['steers a busy steerable agent with the setting on', true, true, true, 'steer'],
      ['interrupts a busy agent that cannot steer', true, true, false, 'interrupt'],
      ['interrupts when the agent omits steerable', true, true, undefined, 'interrupt'],
      ['interrupts with the setting off', true, false, true, 'interrupt'],
      ['interrupts without the agentSteer capability', false, true, true, 'interrupt'],
    ] as const)('%s', async (_name, capability, setting, steerable, priority) => {
      mocks.send.mockResolvedValue(undefined);
      const run = harness(busy(steerable), undefined, undefined, {}, { capability, setting });
      run.channel.put(
        sendMessage(AGENT, { wsId: WS, text: 'also check tests', forceSubmit: true }),
      );
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
      expect(mocks.send).toHaveBeenCalledWith(
        AGENT,
        'also check tests',
        expect.objectContaining({ id: WS }),
        expect.objectContaining({ priority }),
      );
      run.task.cancel();
      await run.task.toPromise();
    });

    it('interrupts an idle steerable agent (nothing to steer)', async () => {
      mocks.send.mockResolvedValue(undefined);
      const run = harness(
        session({ steerable: true }),
        undefined,
        undefined,
        {},
        {
          capability: true,
          setting: true,
        },
      );
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'go', forceSubmit: true }));
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
      expect(mocks.send.mock.calls[0]![3]).toMatchObject({ priority: 'interrupt' });
      run.task.cancel();
      await run.task.toPromise();
    });

    it('keeps an ordinary send unprioritised', async () => {
      mocks.send.mockResolvedValue(undefined);
      const run = harness(
        session({ steerable: true }),
        undefined,
        undefined,
        {},
        {
          capability: true,
          setting: true,
        },
      );
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'plain' }));
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
      expect(mocks.send.mock.calls[0]![3]).not.toHaveProperty('priority', 'steer');
      run.task.cancel();
      await run.task.toPromise();
    });

    it('sends a refused queued steer once as an interrupt', async () => {
      mocks.sendQueuedNow
        .mockResolvedValueOnce({
          success: false,
          error: 'steer-unsupported',
          steerUnsupported: true,
        })
        .mockResolvedValueOnce({ success: true, queued: false, turnId: 'turn-9' });
      const run = harness(busy(true), undefined, undefined, {}, { capability: true });
      const action = run.request(queuedMutation('queued-1', { kind: 'sendNow', mode: 'steer' }));
      await expect(run.outcome(action)).resolves.toMatchObject({ status: 'succeeded' });
      expect(mocks.sendQueuedNow.mock.calls).toEqual([
        [{ agentId: AGENT, workspaceId: WS, messageId: 'queued-1', mode: 'steer' }],
        [{ agentId: AGENT, workspaceId: WS, messageId: 'queued-1' }],
      ]);
      run.task.cancel();
      await run.task.toPromise();
    });

    it('fails the queued steer when the interrupt retry also fails', async () => {
      mocks.sendQueuedNow
        .mockResolvedValueOnce({
          success: false,
          error: 'steer-unsupported',
          steerUnsupported: true,
        })
        .mockResolvedValueOnce({ success: false, error: 'offline' });
      const run = harness(busy(true), undefined, undefined, {}, { capability: true });
      const action = run.request(queuedMutation('queued-1', { kind: 'sendNow', mode: 'steer' }));
      await expect(run.outcome(action)).resolves.toMatchObject({ status: 'failed' });
      expect(mocks.sendQueuedNow).toHaveBeenCalledTimes(2);
      run.task.cancel();
      await run.task.toPromise();
    });

    it('sends a queued entry with mode "steer"', async () => {
      mocks.sendQueuedNow.mockResolvedValue({ success: true, queued: false, turnId: 'turn-9' });
      const run = harness(busy(true), undefined, undefined, {}, { capability: true });
      const action = run.request(queuedMutation('queued-1', { kind: 'sendNow', mode: 'steer' }));
      await expect(run.outcome(action)).resolves.toMatchObject({ status: 'succeeded' });
      expect(mocks.sendQueuedNow).toHaveBeenCalledWith({
        agentId: AGENT,
        workspaceId: WS,
        messageId: 'queued-1',
        mode: 'steer',
      });
      run.task.cancel();
      await run.task.toPromise();
    });
  });

  it('processes different agents concurrently', async () => {
    let resolveFirst!: () => void;
    mocks.send.mockImplementation((agentId: string) => {
      if (agentId !== AGENT) return Promise.resolve();
      return new Promise<void>((resolve) => {
        resolveFirst = resolve;
      });
    });
    const run = harness([
      session(),
      session({ id: OTHER_AGENT, backendSessionId: OTHER_AGENT, name: 'Other Agent' }),
    ]);

    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'blocked' }));
    run.channel.put(sendMessage(OTHER_AGENT, { wsId: WS, text: 'concurrent' }));
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));

    expect(mocks.send).toHaveBeenNthCalledWith(
      2,
      OTHER_AGENT,
      'concurrent',
      expect.objectContaining({ id: WS }),
      expect.any(Object),
    );
    resolveFirst();
    await settle();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('sends the first Chief message without redundantly reloading a settled blank transcript', async () => {
    const chiefWorkspaceId = '__chief__';
    mocks.send.mockResolvedValue(undefined);
    const run = harness(
      session({ workspaceId: chiefWorkspaceId, backendSessionId: null, messages: [] }),
      undefined,
      null,
    );
    run.settleTranscript();

    run.channel.put(
      sendMessage(AGENT, {
        wsId: chiefWorkspaceId,
        text: 'Summarize my active work',
      }),
    );
    await settle();

    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      'Summarize my active work',
      expect.objectContaining({ id: chiefWorkspaceId }),
      {
        imageBlocks: undefined,
        noteIds: undefined,
        messageMetadata: undefined,
        userAppMessageId: undefined,
        priority: undefined,
      },
    );
    expect(run.dispatch).not.toHaveBeenCalledWith(
      refreshChatTranscriptRequested(chiefWorkspaceId, AGENT),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('sends Bench view context to Assistant and keeps it out of displayed text', async () => {
    const { stripInternalDeliveryNotes } = await import('$lib/utils/user-message-presentation');
    mocks.send.mockResolvedValue(undefined);
    setInstalledViews([benchInstallation]);
    const run = harness(
      session({ workspaceId: CHIEF_WORKSPACE_ID }),
      undefined,
      null,
      {},
      {},
      true,
    );
    const context = 'Intent context: {"connectionId":"local","workspaceId":"w"}';
    run.channel.put(
      sendMessage(AGENT, { wsId: '__chief__', text: `Find my labels\n\n${context}` }),
    );
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    const [, content, , options] = mocks.send.mock.calls[0];
    expect(content).toContain(`${context} (`);
    expect(content).toContain('Intent Bench');
    expect(content).toContain('across machines');
    expect(stripInternalDeliveryNotes(content, options.messageMetadata)).toBe('Find my labels');
    expect(stripInternalDeliveryNotes(content)).toBe(content);
    run.task.cancel();
    await run.task.toPromise();
  });

  // Assistant chats name themselves through the daemon's first-turn naming
  // instruction (`ws.workspace.setAgentName`), like workspace agents; the
  // renderer must not pre-empt that by renaming to the message text.
  it('leaves a placeholder-named Assistant chat for the agent to name after a direct send', async () => {
    const chiefWorkspaceId = '__chief__';
    mocks.send.mockResolvedValue(undefined);
    const run = harness(
      session({ workspaceId: chiefWorkspaceId, name: 'New chat', nameExplicitlySet: false }),
      undefined,
      null,
    );

    run.channel.put(sendMessage(AGENT, { wsId: chiefWorkspaceId, text: 'Plan my week' }));
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    await settle();

    expect(mocks.rename).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('leaves a placeholder-named Assistant chat for the agent to name after a queued send', async () => {
    const chiefWorkspaceId = '__chief__';
    mocks.queue.mockResolvedValue({
      success: true,
      turnId: 'turn-queued',
      queuedMessage: { id: 'queued-1', content: 'Plan my week', timestamp: 1 },
    });
    const run = harness(
      session({
        workspaceId: chiefWorkspaceId,
        name: 'New chat',
        nameExplicitlySet: false,
        status: AgentStatus.Active,
        isStreaming: true,
        isProcessing: true,
      }),
      undefined,
      null,
    );

    run.channel.put(sendMessage(AGENT, { wsId: chiefWorkspaceId, text: 'Plan my week' }));
    await vi.waitFor(() => expect(mocks.queue).toHaveBeenCalledTimes(1));
    await settle();

    expect(mocks.rename).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('lets stop bypass a blocked send while ordinary same-agent commands remain FIFO', async () => {
    const gates = Array.from({ length: 3 }, () => {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    });
    const order: string[] = [];
    let sendCount = 0;
    mocks.send.mockImplementation(() => {
      const callIndex = sendCount++;
      order.push(callIndex === 0 ? 'send' : 'retry');
      return gates[callIndex === 0 ? 0 : 2].promise;
    });
    mocks.removeQueued.mockImplementation(() => {
      order.push('remove');
      return gates[1].promise.then(() => ({ success: true }));
    });
    mocks.stop.mockImplementation(() => {
      order.push('stop');
      return Promise.resolve({ success: true });
    });
    const run = harness();
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

    const stop = agentSessionStopChatRequested(AGENT);
    const retry = agentSessionRetryLastMessageRequested(AGENT, WS);
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'first' }));

    await vi.waitFor(() => expect(order).toEqual(['send']));
    run.request(queuedMutation('queued-1', { kind: 'remove' }));
    run.channel.put(retry);
    run.channel.put(stop);
    await stop.promise;

    expect(order).toEqual(['send', 'stop']);
    expect(mocks.stop).toHaveBeenCalledWith(AGENT, WS);
    expect(mocks.removeQueued).not.toHaveBeenCalled();
    await settle();
    expect(order).toEqual(['send', 'stop']);

    gates[0].resolve();
    await vi.waitFor(() => expect(order).toEqual(['send', 'stop', 'remove']));
    gates[1].resolve();
    await vi.waitFor(() => expect(order).toEqual(['send', 'stop', 'remove', 'retry']));
    gates[2].resolve();
    await retry.promise;

    expect(mocks.removeQueued).toHaveBeenCalledWith(AGENT, 'queued-1', WS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('does not let a blocked stop stall an ordinary retry-with-model command', async () => {
    let resolveStop!: () => void;
    mocks.stop.mockReturnValue(
      new Promise<{ success: true }>((resolve) => {
        resolveStop = () => resolve({ success: true });
      }),
    );
    mocks.send.mockResolvedValue(undefined);
    const run = harness();
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));
    const stop = agentSessionStopChatRequested(AGENT);
    const retryWithModel = agentSessionRetryWithModelRequested(AGENT, WS, 'provider:model');

    run.channel.put(stop);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledTimes(1));
    run.channel.put(retryWithModel);
    await retryWithModel.promise;
    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      'retry me',
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ model: 'provider:model' }),
    );

    resolveStop();
    await stop.promise;
    run.task.cancel();
    await run.task.toPromise();
  });

  it('continues the same-agent queue after a command failure', async () => {
    mocks.stop.mockRejectedValue(new Error('stop failed'));
    mocks.removeQueued.mockResolvedValue({ success: true });
    const run = harness();
    const stop = agentSessionStopChatRequested(AGENT);

    run.channel.put(stop);
    run.request(queuedMutation('queued-after-failure', { kind: 'remove' }));

    await expect(stop.promise).rejects.toThrow('stop failed');
    await vi.waitFor(() =>
      expect(mocks.removeQueued).toHaveBeenCalledWith(AGENT, 'queued-after-failure', WS),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    ['edit', { kind: 'edit', content: 'revised' }],
    ['remove', { kind: 'remove' }],
  ] as const)(
    'rejects a queued %s when submission reconciliation blocks it at execution time',
    async (_kind, operation) => {
      const preceding: QueuedMessage = {
        id: 'preceding',
        content: 'first',
        queuedAt: '2026-10-05T00:00:00.000Z',
        position: 0,
      };
      const message: QueuedMessage = {
        id: 'reconciling',
        content: 'original',
        queuedAt: '2026-10-05T00:00:00.000Z',
        position: 1,
      };
      let resolveFirst!: (result: { success: true }) => void;
      mocks.removeQueued.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
      );
      const run = harness(session(), undefined, {
        id: WS,
        name: 'Workspace',
        path: '/repo',
        myRole: 'owner',
      } as Workspace);
      run.dispatch(replaceAgentQueue(AGENT, [preceding, message], WS));
      run.request(queuedMutation(preceding.id, { kind: 'remove' }));
      await vi.waitFor(() => expect(mocks.removeQueued).toHaveBeenCalledTimes(1));
      const currentState = run.state();
      const scope: SubmissionScope = {
        agentId: AGENT,
        workspaceId: WS,
        authority: 'authority',
        principalId: currentState.principal.snapshot!.principal.id,
        participation: selectWorkspaceParticipationContext.select(currentState, WS)!,
        owner: 'owner',
      };
      run.dispatch(pendingScopeActivated(scope, 1));

      const action = run.request(queuedMutation(message.id, operation));
      resolveFirst({ success: true });

      await expect(run.outcome(action)).resolves.toMatchObject({ status: 'failed' });
      expect(mocks.editQueued).not.toHaveBeenCalled();
      expect(mocks.removeQueued).toHaveBeenCalledTimes(1);
      expect(getItem(run.queue().byAgentId[AGENT]!.messages, message.id)).toMatchObject({
        id: message.id,
        content: message.content,
      });
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('keeps send-now atomic and queue removal optimistic when transport fails', async () => {
    mocks.sendQueuedNow.mockResolvedValue({ success: true, turnId: 'turn-1' });
    mocks.removeQueued.mockRejectedValue(new Error('offline'));
    const run = harness();
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'ignored', queuedMessageId: 'queued-1' }));
    run.request(queuedMutation('queued-2', { kind: 'remove' }));
    await settle();

    expect(mocks.sendQueuedNow).toHaveBeenCalledWith({
      agentId: AGENT,
      workspaceId: WS,
      messageId: 'queued-1',
    });
    expect(run.dispatch).toHaveBeenCalledWith(chatQueueProcessingReceived(AGENT, 'turn-1'));
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.removeQueued).toHaveBeenCalledWith(AGENT, 'queued-2', WS);
    expect(
      run.dispatch.mock.calls.some(([action]) => action.type === 'agentQueue/removeQueuedMessage'),
    ).toBe(true);
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    { result: { success: true, queued: false, turnId: 'turn-now' }, outcome: 'delivered' },
    { result: { success: true, queued: true }, outcome: 'queued' },
    { result: { success: true, queued: true, quarantined: true }, outcome: 'quarantined' },
  ])(
    'acknowledges send-now as $outcome without changing the composer or stored attachments',
    async ({ result, outcome }) => {
      mocks.sendQueuedNow.mockResolvedValue(result);
      const run = harness();
      const entries: QueuedMessage[] = [
        {
          id: 'chosen',
          content: 'review fixture',
          queuedAt: '2026-01-01T00:00:00.000Z',
          position: 0,
          imageBlocks: [{ type: 'image', attachmentId: 'fixture-image' }],
          fileBlocks: [{ type: 'file', attachmentId: 'fixture-file', fileName: 'fixture.txt' }],
        },
      ];
      run.dispatch(replaceAgentQueue(AGENT, entries));
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'running turn' }));
      run.dispatch.mockClear();
      const action = run.request(queuedMutation('chosen', { kind: 'sendNow' }));
      await expect(run.outcome(action)).resolves.toMatchObject({
        consumerId: 'panel-a',
        status: 'succeeded',
        sendOutcome: outcome,
      });
      expect(mocks.sendQueuedNow).toHaveBeenCalledExactlyOnceWith({
        agentId: AGENT,
        workspaceId: WS,
        messageId: 'chosen',
      });
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.removeQueued).not.toHaveBeenCalled();
      expect(mocks.toImageReferenceBlocks).not.toHaveBeenCalled();
      expect(
        run.dispatch.mock.calls.some(
          ([sent]) =>
            sent.type === 'transientUi/clearChatDraft' ||
            sent.type === chatLastAttemptedMessageSet.type ||
            (sent.type.startsWith('agentQueue/') && sent.type !== 'agentQueue/mutationFinished'),
        ),
      ).toBe(false);
      if (outcome === 'delivered') {
        expect(run.dispatch).toHaveBeenCalledWith(chatQueueProcessingReceived(AGENT, 'turn-now'));
      } else {
        expect(
          run.dispatch.mock.calls.some(([sent]) => sent.type === chatQueueProcessingReceived.type),
        ).toBe(false);
      }
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it.each(['before', 'after'] as const)(
    'keeps send-now processing payload when its event arrives %s the response',
    async (eventOrder) => {
      const run = harness();
      const original: QueuedMessage = {
        id: 'chosen',
        turnId: 'turn-now',
        content: 'first',
        position: 0,
        queuedAt: '2026-10-02T00:00:00Z',
      };
      const admitted: QueuedMessage = {
        ...original,
        content: 'first\n\nsecond',
        fileBlocks: [{ type: 'file', attachmentId: 'f', fileName: 'file.txt' }],
        messageMetadata: {
          mergedMessageMetadata: [
            { answeredQuestionsMessageId: 'one' },
            { answeredQuestionsMessageId: 'two' },
          ],
        },
      };
      run.dispatch(
        chatQueuedRetryRecordSet(AGENT, original.id, { text: original.content }, original.turnId!),
      );
      run.dispatch(replaceAgentQueue(AGENT, [original], WS));
      mocks.sendQueuedNow.mockImplementation(async () => {
        if (eventOrder === 'before')
          run.dispatch(chatQueueProcessingReceived(AGENT, 'turn-now', [admitted]));
        return { success: true, queued: false, turnId: 'turn-now' };
      });
      const action = run.request(queuedMutation(original.id, { kind: 'sendNow' }));
      await expect(run.outcome(action)).resolves.toMatchObject({ sendOutcome: 'delivered' });
      if (eventOrder === 'after')
        run.dispatch(chatQueueProcessingReceived(AGENT, 'turn-now', [admitted]));
      run.dispatch(replaceAgentQueue(AGENT, [original], WS));
      run.dispatch(replaceAgentQueue(AGENT, [], WS));
      run.dispatch(chatSendFailed(AGENT, 'provider failed', 'turn-now'));
      run.channel.put(agentSessionRetryLastMessageRequested(AGENT, WS));
      await settle();
      await settle();
      expect(mocks.send).toHaveBeenCalledWith(
        AGENT,
        admitted.content,
        expect.anything(),
        expect.objectContaining({
          fileBlocks: admitted.fileBlocks,
          messageMetadata: admitted.messageMetadata,
        }),
      );
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('rejects failed and cancelled send-now requests without retrying or dropping the queued item', async () => {
    mocks.sendQueuedNow.mockResolvedValueOnce({ success: false, error: 'already drained' });
    const run = harness();
    const failed = run.request(queuedMutation('gone', { kind: 'sendNow' }));
    await expect(run.outcome(failed)).resolves.toMatchObject({
      status: 'failed',
      error: 'already drained',
    });
    mocks.sendQueuedNow.mockReturnValue(new Promise(() => {}));
    const active = run.request(queuedMutation('waiting', { kind: 'sendNow' }));
    const queued = run.request(queuedMutation('later', { kind: 'sendNow' }));
    await vi.waitFor(() => expect(mocks.sendQueuedNow).toHaveBeenCalledTimes(2));
    run.task.cancel();
    await run.task.toPromise();
    for (const action of [active, queued]) {
      expect(getItem(run.queue().mutations, action.payload[0].requestId)?.status).toBe('cancelled');
    }
    expect(mocks.sendQueuedNow).toHaveBeenCalledTimes(2);
    expect(mocks.send).not.toHaveBeenCalled();
    expect(mocks.removeQueued).not.toHaveBeenCalled();
    expect(
      run.dispatch.mock.calls.some(
        ([sent]) =>
          sent.type === chatSendFailed.type || sent.type === chatLastAttemptedMessageSet.type,
      ),
    ).toBe(false);
  });

  it('surfaces a direct-send RPC failure via chatSendFailed with the retry payload preserved (monorepo#3040)', async () => {
    // Reaped-agent contract (intent-hq/intentd#1356): sends to an evicted
    // process auto-restore, so a THROW from sendMessage is a genuine failure
    // (agent deleted / RPC error) — it must surface in the chat, never render
    // as silently accepted. `chatLastAttemptedMessageSet` was dispatched
    // before the wire call, so the failure banner's "Try again" can resend.
    mocks.send.mockRejectedValue(new Error('Agent not found: agent-send'));
    const run = harness();
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'hello after reap' }));
    await settle();

    expect(run.dispatch).toHaveBeenCalledWith(
      chatLastAttemptedMessageSet(AGENT, { text: 'hello after reap' }),
    );
    // The positive assertion above is satisfied by the pre-wire dispatch, so
    // also pin the invariant: the direct-send catch must never null the retry
    // record (the way the sendQueuedNow failure paths do) — that would break
    // the failure banner's "Try again".
    expect(run.dispatch).not.toHaveBeenCalledWith(chatLastAttemptedMessageSet(AGENT, null));
    expect(run.dispatch).toHaveBeenCalledWith(chatSendFailed(AGENT, 'Agent not found: agent-send'));
    run.task.cancel();
    await run.task.toPromise();
  });

  // §5.54: a turn refused because the selected profile was removed (or its
  // base provider disabled) asks for a replacement and flags the picker.
  it('turns a provider-profile-replacement-required refusal into a replacement prompt', async () => {
    const { BackendError } = await import('$lib/client/live/backend-transport-types');
    mocks.send.mockRejectedValue(
      new BackendError({
        code: 'invalid_params',
        rpcCode: -32602,
        message: 'provider profile codex@pwork needs a replacement',
        data: {
          code: 'provider-profile-replacement-required',
          providerRef: 'codex@pwork',
          reason: 'profile-missing',
        },
      }),
    );
    const run = harness();
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'next turn' }));
    await settle();

    const failed = run.dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === chatSendFailed.type);
    expect(failed?.payload[1]).toMatch(/Choose another model/);
    expect(run.state().agentSessions.byAgentId[AGENT]?.providerReplacementRequired).toEqual({
      providerRef: 'codex@pwork',
      reason: 'profile-missing',
    });
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each([
    [
      'remote-agent-unsupported: attachments need a newer backend',
      () => m.remoteAgent_attachmentsUnsupported_error(),
    ],
    [
      "attachments-too-large-for-machine: agent.sendMessage: this message's text and images come to 9437184 bytes on the link to the remote machine, over its 8388608-byte limit; send fewer or smaller images",
      () => m.remoteAgent_attachmentsTooLargeSized_error({ size: '9', limit: '8' }),
    ],
  ])('reads a remote agent attachment refusal in plain words: %s', async (message, expected) => {
    const { BackendError } = await import('$lib/client/live/backend-transport-types');
    mocks.send.mockRejectedValue(
      new BackendError({ code: 'invalid_params', rpcCode: -32602, message }),
    );
    const run = harness();
    run.channel.put(
      sendMessage(AGENT, {
        wsId: WS,
        text: 'see attached',
        imageBlocks: [{ type: 'image', attachmentId: 'att-1', mimeType: 'image/png' }],
      }),
    );
    await settle();

    expect(run.dispatch).toHaveBeenCalledWith(chatSendFailed(AGENT, expected()));
    run.task.cancel();
    await run.task.toPromise();
  });

  describe('Unsloth model switch confirmation', () => {
    async function switchRefusal() {
      const { BackendError } = await import('$lib/client/live/backend-transport-types');
      return new BackendError({
        code: 'invalid_params',
        rpcCode: -32602,
        message: 'switching the Unsloth server unloads the model for 2 other agents',
        data: {
          code: 'unsloth-model-switch-confirmation-required',
          currentModel: 'unsloth/Qwen3-4B-GGUF',
          requestedModel: 'unsloth/gemma-3-27b-it-GGUF',
          agents: [
            {
              agentId: 'agent-a',
              agentName: 'Planner',
              workspaceId: 'ws-a',
              workspaceTitle: 'Dark mode',
            },
            {
              agentId: 'agent-b',
              agentName: 'Reviewer',
              workspaceId: 'ws-b',
              workspaceTitle: null,
            },
          ],
        },
      });
    }

    it('asks before switching, naming the affected agents, then resends confirmed', async () => {
      mocks.send.mockRejectedValueOnce(await switchRefusal()).mockResolvedValueOnce(undefined);
      mocks.confirm.mockResolvedValue(true);
      const run = harness(session({ model: 'unsloth/gemma-3-27b-it-GGUF' }));
      run.channel.put(
        sendMessage(AGENT, { wsId: WS, text: 'next turn', messageMetadata: { source: 'chat' } }),
      );
      // The confirmed resend is a fresh command on the agent's queue; the
      // store feeds dispatched actions back to the saga.
      const resend = await vi.waitFor(() => {
        const action = run.dispatch.mock.calls
          .map(([dispatched]) => dispatched)
          .find((dispatched) => dispatched.type === sendMessage.type);
        expect(action).toBeDefined();
        return action;
      });
      run.channel.put(resend);
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));

      const [request] = mocks.confirm.mock.calls[0];
      expect(request.items).toEqual([
        { label: 'Planner', detail: 'Dark mode' },
        { label: 'Reviewer' },
      ]);
      const [, content, , resent] = mocks.send.mock.calls[1];
      expect(content).toBe('next turn');
      expect(resent.messageMetadata).toEqual({
        source: 'chat',
        confirmUnslothModelSwitch: true,
      });
      expect(mocks.send.mock.calls[0][3].messageMetadata).toEqual({ source: 'chat' });
      run.task.cancel();
      await run.task.toPromise();
    });

    it('rejects a refused submission and resends it under a fresh admission', async () => {
      mocks.send.mockRejectedValueOnce(await switchRefusal());
      mocks.confirm.mockResolvedValue(true);
      const run = harness(session({ model: 'unsloth/gemma-3-27b-it-GGUF' }), undefined, {
        id: WS,
        name: 'Workspace',
        path: '/repo',
        myRole: 'owner',
      } as Workspace);
      const payload = { wsId: WS, text: 'next turn' };
      const admitted = admitChatMessage(
        {
          get state() {
            return run.state();
          },
          dispatch: run.dispatch,
        },
        AGENT,
        payload,
      );
      expect(admitted).not.toBeNull();
      mocks.prepareRetry.mockResolvedValueOnce({
        isCurrent: () => true,
        scope: admitted!.scope,
        submission: { id: 'fresh-submission', appMessageId: 'fresh-app-message' },
      });
      run.channel.put(
        sendMessage(AGENT, {
          ...payload,
          submission: { scope: admitted!.scope, id: admitted!.submission.id },
        }),
      );
      await vi.waitFor(() => expect(mocks.prepareRetry).toHaveBeenCalledTimes(1));

      const [, , refused] = mocks.prepareRetry.mock.calls[0];
      expect(refused.submission?.outcome).toBe('rejected');
      expect(selectChatLastAttemptedMessage.select(run.state(), AGENT)).toBe(refused);
      const resend = await vi.waitFor(() => {
        const action = run.dispatch.mock.calls
          .map(([dispatched]) => dispatched)
          .find((dispatched) => dispatched.type === sendMessage.type);
        expect(action).toBeDefined();
        return action;
      });
      expect(resend.payload.payload).toMatchObject({
        text: 'next turn',
        userAppMessageId: 'fresh-app-message',
        submission: { id: 'fresh-submission' },
        messageMetadata: { confirmUnslothModelSwitch: true },
      });
      run.task.cancel();
      await run.task.toPromise();
    });

    it('does not resend once a newer message replaced the refused one', async () => {
      mocks.send.mockRejectedValueOnce(await switchRefusal()).mockResolvedValue(undefined);
      let answer: (accepted: boolean) => void = () => {};
      mocks.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const run = harness();
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'next turn' }));
      await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'something else' }));
      await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(2));

      answer(true);
      await settle();
      await settle();
      expect(mocks.send).toHaveBeenCalledTimes(2);
      expect(run.dispatch.mock.calls.some(([action]) => action.type === sendMessage.type)).toBe(
        false,
      );
      expect(
        mocks.send.mock.calls.some(
          ([, , , options]) => options?.messageMetadata?.confirmUnslothModelSwitch,
        ),
      ).toBe(false);
      run.task.cancel();
      await run.task.toPromise();
    });

    it('does not resend when the agent model changed while the dialog was open', async () => {
      mocks.send.mockRejectedValueOnce(await switchRefusal()).mockResolvedValue(undefined);
      let answer: (accepted: boolean) => void = () => {};
      mocks.confirm.mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const run = harness(session({ model: 'unsloth/gemma-3-27b-it-GGUF' }));
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'next turn' }));
      await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
      run.dispatch(updateSession(AGENT, { model: 'unsloth/Llama-3.2-3B-GGUF' }));

      answer(true);
      await settle();
      await settle();
      expect(run.dispatch.mock.calls.some(([action]) => action.type === sendMessage.type)).toBe(
        false,
      );
      run.task.cancel();
      await run.task.toPromise();
    });

    it('leaves the message unsent when the user cancels', async () => {
      mocks.send.mockRejectedValueOnce(await switchRefusal());
      mocks.confirm.mockResolvedValue(false);
      const run = harness();
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'next turn' }));
      await vi.waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(1));
      await settle();

      expect(mocks.send).toHaveBeenCalledTimes(1);
      expect(run.dispatch.mock.calls.some(([action]) => action.type === chatSendFailed.type)).toBe(
        true,
      );
      run.task.cancel();
      await run.task.toPromise();
    });
  });

  it('queues a normal send for a busy agent with the exact daemon payload', async () => {
    mocks.queue.mockResolvedValue({
      success: true,
      turnId: 'turn-queued',
      queuedMessage: { id: 'queued-1', content: 'later', timestamp: 1 },
    });
    const run = harness(
      session({
        status: AgentStatus.Active,
        isStreaming: true,
        isProcessing: true,
      }),
    );
    run.channel.put(
      sendMessage(AGENT, {
        wsId: WS,
        text: 'later',
        imageBlocks: [{ type: 'image', data: 'abc', mimeType: 'image/png' }],
      }),
    );
    await settle();

    // Queued sends carry the converted reference blocks too — the retry
    // record matches the wire payload (no re-upload on retry).
    expect(mocks.queue).toHaveBeenCalledWith(AGENT, 'later', {
      workspaceId: WS,
      imageBlocks: [{ type: 'image', attachmentId: 'attach-0', mimeType: 'image/png' }],
    });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(run.dispatch).toHaveBeenCalledWith(
      chatQueuedRetryRecordSet(
        AGENT,
        'queued-1',
        {
          text: 'later',
          options: {
            imageBlocks: [{ type: 'image', attachmentId: 'attach-0', mimeType: 'image/png' }],
          },
        },
        'turn-queued',
      ),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('forwards the Q&A answer tag on the busy-agent queue payload', async () => {
    const messageMetadata = { type: 'question_answers', answeredQuestionsMessageId: 'msg-q1' };
    mocks.queue.mockResolvedValue({
      success: true,
      turnId: 'turn-queued',
      queuedMessage: { id: 'queued-1', content: 'Q: Auth method\nA: OAuth', timestamp: 1 },
    });
    const run = harness(
      session({ status: AgentStatus.Active, isStreaming: true, isProcessing: true }),
    );
    run.channel.put(
      sendMessage(AGENT, { wsId: WS, text: 'Q: Auth method\nA: OAuth', messageMetadata }),
    );
    await settle();

    expect(mocks.queue).toHaveBeenCalledWith(AGENT, 'Q: Auth method\nA: OAuth', {
      workspaceId: WS,
      messageMetadata,
    });
    expect(mocks.send).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('skips the queue-on-send seed when a live agent:queue:updated snapshot superseded the queue RPC (monorepo#2481)', async () => {
    // The daemon delivered the queued entry and emitted an EMPTY
    // agent:queue:updated snapshot while the agent.queueMessage response was
    // still in flight — seeding from the stale echo would re-add the row.
    const supersededQueuedMessage: QueuedMessage = {
      id: 'queued-superseded',
      content: 'later',
      queuedAt: '2026-08-15T14:00:00.000Z',
      position: 0,
      turnId: 'turn-superseded',
    };
    mocks.queue.mockImplementation(async () => {
      noteAgentQueueEventSnapshotApplied(AGENT, WS);
      return {
        success: true,
        turnId: 'turn-superseded',
        queuedMessage: supersededQueuedMessage,
      };
    });
    const run = harness(
      session({ status: AgentStatus.Active, isStreaming: true, isProcessing: true }),
    );
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'later' }));
    await settle();
    await settle();

    // A drained row must not regain a stale parked retry payload.
    expect(run.dispatch).not.toHaveBeenCalledWith(
      chatQueuedRetryRecordSet(AGENT, 'queued-superseded', { text: 'later' }, 'turn-superseded'),
    );
    expect(run.dispatch.mock.calls.some(([action]) => action.type === replaceAgentQueue.type)).toBe(
      false,
    );
    // The guard trip must be followed by a reconciling hydrate: client-side
    // apply order cannot rank the superseding snapshot against the echo, so
    // the daemon's true queue is re-read instead of trusting either side
    // (monorepo#2486 review).
    expect(mocks.hydrateQueue).toHaveBeenCalledWith(AGENT, WS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it.each(
    [true, false].flatMap((prior) =>
      [
        'snapshot-first',
        'processing-first',
        'ack-only',
        'lagged-old-snapshot',
        'stale-after-processing',
        'legacy-lagged',
        'batch',
        'recovered-before-ack',
      ].map((order) => [prior, order] as const),
    ),
  )(
    'retries the processed snapshot after a delayed response (prior record: %s, order: %s)',
    async (hasPriorRecord, order) => {
      const first: QueuedMessage = {
        id: 'survivor',
        turnId: 'survivor',
        content: 'first',
        position: 0,
        queuedAt: '2026-10-02T00:00:00Z',
      };
      const latest: QueuedMessage = {
        ...first,
        content: 'first\n\nsecond\n\nthird',
        fileBlocks: [
          { type: 'file', attachmentId: 'first-file', fileName: 'first.txt' },
          { type: 'file', attachmentId: 'third-file', fileName: 'third.txt' },
        ],
        messageMetadata: {
          mergedMessageMetadata: [
            { type: 'question_answers', answeredQuestionsMessageId: 'question-one' },
            { type: 'question_answers', answeredQuestionsMessageId: 'question-two' },
          ],
        },
      };
      const run = harness(session({ isStreaming: true, isProcessing: true }));
      const bob: QueuedMessage = {
        ...first,
        id: 'bob',
        turnId: 'bob-turn',
        content: 'Bob input',
        fileBlocks: [{ type: 'file', attachmentId: 'bob-file', fileName: 'bob.txt' }],
        messageMetadata: {
          fromPrincipalId: 'bob',
          type: 'question_answers',
          answeredQuestionsMessageId: 'question-bob',
        },
      };
      const processedRows = order === 'batch' ? [latest, bob] : [latest];
      const expectedContent = order === 'batch' ? latest.content + '\n\nBob input' : latest.content;
      const expectedFiles =
        order === 'batch' ? [...latest.fileBlocks!, ...bob.fileBlocks!] : latest.fileBlocks;
      const expectedMetadata =
        order === 'batch'
          ? {
              mergedMessageMetadata: [
                ...(latest.messageMetadata!.mergedMessageMetadata as unknown[]),
                bob.messageMetadata,
              ],
            }
          : latest.messageMetadata;
      if (hasPriorRecord)
        run.dispatch(chatQueuedRetryRecordSet(AGENT, first.id, { text: first.content }, first.id));
      run.dispatch(replaceAgentQueue(AGENT, [first], WS));
      mocks.queue.mockImplementation(async () => {
        if (order === 'lagged-old-snapshot' || order === 'legacy-lagged') {
          run.dispatch(replaceAgentQueue(AGENT, [first], WS));
          noteAgentQueueEventSnapshotApplied(AGENT, WS);
        }
        if (order !== 'snapshot-first')
          run.dispatch(
            chatQueueProcessingReceived(
              AGENT,
              first.id,
              order === 'legacy-lagged'
                ? undefined
                : order === 'recovered-before-ack'
                  ? [first]
                  : processedRows,
            ),
          );
        if (order !== 'ack-only' && order !== 'lagged-old-snapshot' && order !== 'legacy-lagged') {
          run.dispatch(replaceAgentQueue(AGENT, [latest], WS));
          noteAgentQueueEventSnapshotApplied(AGENT, WS);
        }
        if (order === 'snapshot-first')
          run.dispatch(
            chatQueueProcessingReceived(
              AGENT,
              first.id,
              order === 'legacy-lagged'
                ? undefined
                : order === 'recovered-before-ack'
                  ? [first]
                  : processedRows,
            ),
          );
        if (order === 'recovered-before-ack') {
          run.dispatch(
            chatQueueProcessingReceived(AGENT, first.id, [{ ...latest, id: 'recovered-id' }]),
          );
        }
        if (order === 'stale-after-processing') {
          run.dispatch(replaceAgentQueue(AGENT, [first], WS));
          noteAgentQueueEventSnapshotApplied(AGENT, WS);
        }
        run.dispatch(replaceAgentQueue(AGENT, [], WS));
        noteAgentQueueEventSnapshotApplied(AGENT, WS);
        return {
          success: true,
          turnId: order === 'batch' ? bob.turnId : first.id,
          queuedMessage:
            order === 'batch'
              ? bob
              : order === 'ack-only' || order === 'lagged-old-snapshot' || order === 'legacy-lagged'
                ? latest
                : { ...first, content: 'first\n\nsecond' },
        };
      });
      run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'second' }));
      await settle();
      await settle();
      run.dispatch(chatSendFailed(AGENT, 'turn failed', first.id));
      run.dispatch(bulkUpsertSessions([session()]));
      run.channel.put(agentSessionRetryLastMessageRequested(AGENT, WS));
      await settle();
      await settle();
      expect(mocks.send).toHaveBeenCalledWith(
        AGENT,
        expectedContent,
        expect.anything(),
        expect.objectContaining({
          fileBlocks: expectedFiles,
          messageMetadata: expectedMetadata,
        }),
      );
      run.task.cancel();
      await run.task.toPromise();
    },
  );

  it('replaces the surviving row in place after append and parks the full retry payload', async () => {
    const original: QueuedMessage = {
      id: 'surviving',
      turnId: 'surviving',
      content: 'first',
      queuedAt: '2026-10-02T00:00:00Z',
      position: 0,
      messageMetadata: { fromPrincipalId: 'alice' },
      imageBlocks: [{ type: 'image', attachmentId: 'first-image' }],
    };
    const system: QueuedMessage = {
      id: 'system',
      content: 'wake',
      queuedAt: original.queuedAt,
      position: 1,
      messageMetadata: { source: 'system' },
    };
    const merged = {
      ...original,
      content: 'first\n\nsecond',
      fileBlocks: [{ type: 'file' as const, attachmentId: 'second-file', fileName: 'report.txt' }],
    };
    mocks.queue.mockResolvedValue({ success: true, turnId: 'surviving', queuedMessage: merged });
    const run = harness(session({ isStreaming: true, isProcessing: true }));
    run.dispatch(replaceAgentQueue(AGENT, [original, system], WS));
    run.channel.put(
      sendMessage(AGENT, { wsId: WS, text: 'second', fileBlocks: merged.fileBlocks }),
    );
    await settle();
    await settle();
    expect(run.dispatch).toHaveBeenCalledWith(replaceAgentQueue(AGENT, [merged, system], WS));
    expect(run.dispatch).toHaveBeenCalledWith(
      chatQueuedRetryRecordSet(
        AGENT,
        'surviving',
        {
          text: 'first\n\nsecond',
          options: {
            imageBlocks: original.imageBlocks,
            fileBlocks: merged.fileBlocks,
            messageMetadata: original.messageMetadata,
          },
        },
        'surviving',
      ),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('seeds the queue mirror from the queue RPC echo when no live snapshot intervened', async () => {
    const freshQueuedMessage: QueuedMessage = {
      id: 'queued-fresh',
      content: 'later',
      queuedAt: '2026-08-15T14:00:00.000Z',
      position: 0,
      turnId: 'turn-fresh',
    };
    mocks.queue.mockResolvedValue({
      success: true,
      turnId: 'turn-fresh',
      queuedMessage: freshQueuedMessage,
    });
    const run = harness(
      session({ status: AgentStatus.Active, isStreaming: true, isProcessing: true }),
    );
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'later' }));
    await settle();

    expect(run.dispatch).toHaveBeenCalledWith(replaceAgentQueue(AGENT, [freshQueuedMessage], WS));
    run.task.cancel();
    await run.task.toPromise();
  });

  it('threads attachment-reference fileBlocks through direct send, busy-agent queue, and retry', async () => {
    const fileBlocks = [
      {
        type: 'file' as const,
        attachmentId: 'att-uuid-1',
        fileName: 'dump.har',
        mimeType: 'application/json',
        size: 12_582_912,
      },
    ];

    // Direct attachment-only send: fileBlocks reach sendAgentMessage's options verbatim.
    mocks.send.mockResolvedValue(undefined);
    const directRun = harness();
    directRun.channel.put(sendMessage(AGENT, { wsId: WS, text: '', fileBlocks }));
    await settle();
    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      '',
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ fileBlocks }),
    );
    directRun.task.cancel();
    await directRun.task.toPromise();
    vi.clearAllMocks();

    // Busy agent: fileBlocks ride the daemon queue payload and the recorded
    // retry attempt.
    mocks.queue.mockResolvedValue({
      success: true,
      turnId: 'turn-queued',
      queuedMessage: {
        id: 'queued-1',
        content: '',
        queuedAt: '2026-10-02T00:00:00Z',
        position: 0,
        fileBlocks,
      },
    });
    const queueRun = harness(
      session({ status: AgentStatus.Active, isStreaming: true, isProcessing: true }),
    );
    queueRun.channel.put(sendMessage(AGENT, { wsId: WS, text: '', fileBlocks }));
    await settle();
    expect(mocks.queue).toHaveBeenCalledWith(AGENT, '', { workspaceId: WS, fileBlocks });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(queueRun.dispatch).toHaveBeenCalledWith(
      chatQueuedRetryRecordSet(
        AGENT,
        'queued-1',
        { text: '', options: { fileBlocks } },
        'turn-queued',
      ),
    );
    queueRun.task.cancel();
    await queueRun.task.toPromise();
    vi.clearAllMocks();

    // Retry: the recorded attempt's fileBlocks are resent.
    mocks.send.mockResolvedValue(undefined);
    const retryRun = harness();
    retryRun.setChat(chatLastAttemptedMessageSet(AGENT, { text: '', options: { fileBlocks } }));
    const retry = agentSessionRetryLastMessageRequested(AGENT, WS);
    retryRun.channel.put(retry);
    await expect(retry.promise).resolves.toBeUndefined();
    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      '',
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ fileBlocks }),
    );
    retryRun.task.cancel();
    await retryRun.task.toPromise();
  });

  it('retries with the requested model and handles exact stop results and payloads', async () => {
    mocks.send.mockResolvedValue(undefined);
    mocks.stop
      .mockResolvedValueOnce({ success: false, error: 'already stopped' })
      .mockRejectedValueOnce(new Error('stop failed'));
    const run = harness();
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));
    const retry = agentSessionRetryWithModelRequested(AGENT, WS, 'provider:new-model');
    run.channel.put(retry);
    await expect(retry.promise).resolves.toBeUndefined();
    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      'retry me',
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ model: 'provider:new-model' }),
    );

    const successfulStop = agentSessionStopChatRequested(AGENT);
    run.channel.put(successfulStop);
    await expect(successfulStop.promise).resolves.toBeUndefined();
    expect(mocks.stop).toHaveBeenNthCalledWith(1, AGENT, WS);
    const failedStop = agentSessionStopChatRequested(AGENT);
    run.channel.put(failedStop);
    await expect(failedStop.promise).rejects.toThrow('stop failed');
    expect(mocks.stop).toHaveBeenNthCalledWith(2, AGENT, WS);
    run.task.cancel();
    await run.task.toPromise();
  });

  it('rejects a retry on an unexpected throw and when active work is cancelled', async () => {
    const stateError = new Error('state unavailable');
    const thrownRun = harness(session(), () => stateError);
    thrownRun.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));
    const thrownRetry = agentSessionRetryLastMessageRequested(AGENT, WS);
    thrownRun.channel.put(thrownRetry);
    await expect(thrownRetry.promise).rejects.toThrow('state unavailable');
    thrownRun.task.cancel();
    await thrownRun.task.toPromise();

    mocks.send.mockReset().mockReturnValue(new Promise(() => {}));
    const cancelledRun = harness();
    cancelledRun.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));
    const cancelledRetry = agentSessionRetryLastMessageRequested(AGENT, WS);
    const cancellation = cancelledRetry.promise.catch((error) => error);
    cancelledRun.channel.put(cancelledRetry);
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    cancelledRun.task.cancel();
    await cancelledRun.task.toPromise();
    await expect(cancellation).resolves.toEqual(
      expect.objectContaining({ message: expect.stringContaining('cancelled') }),
    );
  });

  it('settles active and queued same-agent promise actions once on cancellation', async () => {
    mocks.stop.mockReturnValue(new Promise(() => {}));
    mocks.send.mockReturnValue(new Promise(() => {}));
    const run = harness();
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry after stop', options: {} }));
    const activeStop = agentSessionStopChatRequested(AGENT);
    const concurrentRetry = agentSessionRetryLastMessageRequested(AGENT, WS);
    const concurrentModelRetry = agentSessionRetryWithModelRequested(AGENT, WS, 'provider:model');
    const stopSettlement = activeStop.promise.catch((error) => error);
    const retrySettlement = concurrentRetry.promise.catch((error) => error);
    const modelRetrySettlement = concurrentModelRetry.promise.catch((error) => error);

    run.channel.put(activeStop);
    await vi.waitFor(() => expect(mocks.stop).toHaveBeenCalledWith(AGENT, WS));
    run.channel.put(concurrentRetry);
    await vi.waitFor(() => expect(mocks.send).toHaveBeenCalledTimes(1));
    run.channel.put(concurrentModelRetry);
    await settle();
    expect(mocks.send).toHaveBeenCalledTimes(1);
    run.task.cancel();
    await run.task.toPromise();

    await expect(stopSettlement).resolves.toEqual(
      expect.objectContaining({ message: expect.stringContaining('cancelled') }),
    );
    await expect(retrySettlement).resolves.toEqual(
      expect.objectContaining({ message: expect.stringContaining('cancelled') }),
    );
    await expect(modelRetrySettlement).resolves.toEqual(
      expect.objectContaining({ message: expect.stringContaining('cancelled') }),
    );
    expect(
      run.dispatch.mock.calls.filter(([action]) => action.type === activeStop.failure.type),
    ).toHaveLength(1);
    expect(
      run.dispatch.mock.calls.filter(([action]) => action.type === concurrentRetry.failure.type),
    ).toHaveLength(1);
    expect(
      run.dispatch.mock.calls.filter(
        ([action]) => action.type === concurrentModelRetry.failure.type,
      ),
    ).toHaveLength(1);
  });

  it('awaits and isolates no-retry toast failures before resolving', async () => {
    mocks.toastInfo.mockImplementationOnce(() => {
      throw new Error('toast unavailable');
    });
    const run = harness();
    const retry = agentSessionRetryLastMessageRequested(AGENT, WS);
    run.channel.put(retry);

    await expect(retry.promise).resolves.toBeUndefined();
    await vi.waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledTimes(1));
    run.task.cancel();
    await run.task.toPromise();
  });

  it('sends normally to an archived workspace with no suggestion toast (daemon auto-unarchives)', async () => {
    mocks.send.mockResolvedValue(undefined);
    const archivedWorkspace = {
      id: WS,
      name: 'Workspace',
      path: '/repo',
      status: WorkspaceStatusEnum.Archived,
      archived: true,
    } as Workspace;
    const run = harness(session(), undefined, archivedWorkspace);
    run.channel.put(sendMessage(AGENT, { wsId: WS, text: 'hello archived' }));
    await settle();

    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      'hello archived',
      expect.objectContaining({ id: WS }),
      expect.any(Object),
    );
    expect(mocks.toastInfo).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retry-from-stalled stops the hung turn and re-sends the last attempt with interrupt priority', async () => {
    mocks.stop.mockResolvedValue({ success: true });
    mocks.send.mockResolvedValue(undefined);
    const run = harness();
    run.setChat(
      streamStatusReceived(
        AGENT,
        { phase: 'stalled', message: 'No model activity', level: 'warn', timestamp: Date.now() },
        false,
      ),
    );
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'stalled send', options: {} }));

    const retry = agentSessionRetryFromStalledRequested(AGENT, WS);
    run.channel.put(retry);
    await expect(retry.promise).resolves.toBeUndefined();

    expect(mocks.stop).toHaveBeenCalledWith(AGENT, WS);
    expect(mocks.send).toHaveBeenCalledWith(
      AGENT,
      'stalled send',
      expect.objectContaining({ id: WS }),
      expect.objectContaining({ priority: 'interrupt' }),
    );
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retry-from-stalled abandons the re-send when the user cancels mid-retry', async () => {
    // The retry's own stop RPC hangs while the user clicks Cancel: the
    // concurrent agentSessionStopChatRequested must win the race so no
    // message is re-sent after the user chose to stop.
    let releaseRetryStop!: (value: { success: boolean }) => void;
    mocks.stop
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseRetryStop = resolve;
          }),
      )
      .mockResolvedValue({ success: true });
    mocks.send.mockResolvedValue(undefined);
    const run = harness();
    run.setChat(
      streamStatusReceived(
        AGENT,
        { phase: 'stalled', message: 'No model activity', level: 'warn', timestamp: Date.now() },
        false,
      ),
    );
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'stalled send', options: {} }));

    const retry = agentSessionRetryFromStalledRequested(AGENT, WS);
    run.channel.put(retry);
    await settle();
    expect(mocks.stop).toHaveBeenCalledTimes(1);

    const stop = agentSessionStopChatRequested(AGENT);
    run.channel.put(stop);
    releaseRetryStop({ success: true });

    await expect(retry.promise).resolves.toBeUndefined();
    await expect(stop.promise).resolves.toBeUndefined();
    expect(mocks.send).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retry-from-stalled is a no-op when the stall is no longer active', async () => {
    const run = harness();
    // Stalled event followed by a later stream chunk: stall superseded.
    run.setChat(
      streamStatusReceived(
        AGENT,
        { phase: 'stalled', message: 'No model activity', level: 'warn', timestamp: 1_000 },
        false,
      ),
    );
    run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'stalled send', options: {} }));
    run.dispatch(streamActivityReceived(AGENT, true, 2_000));

    const retry = agentSessionRetryFromStalledRequested(AGENT, WS);
    run.channel.put(retry);
    await expect(retry.promise).resolves.toBeUndefined();

    expect(mocks.stop).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    run.task.cancel();
    await run.task.toPromise();
  });

  it('retry-from-stalled with no recorded attempt stops the turn and toasts', async () => {
    mocks.stop.mockResolvedValue({ success: true });
    const run = harness();
    run.setChat(
      streamStatusReceived(
        AGENT,
        { phase: 'stalled', message: 'No model activity', level: 'warn', timestamp: Date.now() },
        false,
      ),
    );

    const retry = agentSessionRetryFromStalledRequested(AGENT, WS);
    run.channel.put(retry);
    await expect(retry.promise).resolves.toBeUndefined();

    expect(mocks.stop).toHaveBeenCalledWith(AGENT, WS);
    expect(mocks.send).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledTimes(1));
    run.task.cancel();
    await run.task.toPromise();
  });
  describe('retry on another provider (#4455)', () => {
    const OTHER_PROVIDER = 'codex';

    beforeEach(() => {
      // `vi.clearAllMocks()` keeps mock implementations, so without an
      // explicit per-test seed each case would silently inherit the previous
      // test's catalog and fail when run in isolation (`-t`). Reset both
      // saga-facing mocks and install the default catalog; tests that need a
      // different shape override it below. Row order matters: the isDefault
      // row must win over the first row, so the catalog deliberately puts a
      // non-default first.
      mocks.getModelsForProvider.mockReset();
      mocks.setModel.mockReset();
      mocks.send.mockReset();
      mocks.queue.mockReset();
      mocks.agentRetry.mockReset();
      mocks.getModelsForProvider.mockResolvedValue({
        models: [
          { value: 'gpt-5-mini', label: 'Mini' },
          { value: 'gpt-5-codex', label: 'Codex', isDefault: true },
        ],
      });
      mocks.setModel.mockResolvedValue({ ok: true, data: { success: true } });
      mocks.send.mockResolvedValue(undefined);
    });

    /** The wire sends issued by the redrive, as `[agentId, text, model]`. */
    function sentTurns() {
      return mocks.send.mock.calls.map(([agentId, text, , options]) => [
        agentId,
        text,
        options?.model,
      ]);
    }

    it('switches the session to the provider default model, then redrives the turn', async () => {
      const run = harness();
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      run.channel.put(retry);
      await expect(retry.promise).resolves.toBeUndefined();

      expect(mocks.getModelsForProvider).toHaveBeenCalledWith(OTHER_PROVIDER, { workspaceId: WS });
      expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-codex', WS, OTHER_PROVIDER);
      // The redrive MUST carry the newly picked model as an explicit
      // override on the wire: the plain last-message retry resolves the
      // model from the recorded attempt (the exhausted provider's model) or
      // the stale Redux session, either of which re-sends the model we just
      // switched away from and defeats the recovery.
      expect(sentTurns()).toEqual([[AGENT, 'retry me', 'gpt-5-codex']]);
      // The redrive ran inline; it is not re-queued as its own command.
      expect(
        run.dispatch.mock.calls.filter(
          ([action]) =>
            action.type === agentSessionRetryWithModelRequested.type ||
            action.type === agentSessionRetryLastMessageRequested.type,
        ),
      ).toHaveLength(0);
      expect(mocks.toastError).not.toHaveBeenCalled();
      run.task.cancel();
      await run.task.toPromise();
    });

    it('a second provider click queued during the first switch cannot hijack the first redrive', async () => {
      // The provider buttons stay rendered while the first click's catalog
      // and setModel RPCs are in flight, so a second click is already queued
      // on the per-agent FIFO by the time the first handler is ready to
      // redrive. If that redrive were put back onto the FIFO it would run
      // AFTER the second click's setModel, sending the first provider's
      // model against the second provider's live session. Each click must
      // therefore complete switch + send before the next click's switch.
      //
      // Once the first redrive's turn is live the session is responding, so
      // the second click's redrive takes the ordinary enqueue path (the
      // daemon drains it on the session's then-current provider) rather than
      // a second direct send — the same rule as any send during a turn.
      const SECOND_PROVIDER = 'claude-code';
      mocks.getModelsForProvider.mockImplementation(async (providerId: string) => ({
        models:
          providerId === OTHER_PROVIDER
            ? [{ value: 'gpt-5-codex', label: 'Codex', isDefault: true }]
            : [{ value: 'claude-opus', label: 'Opus', isDefault: true }],
      }));
      mocks.queue.mockResolvedValue({ success: true });
      const run = harness();
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const first = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      const second = agentSessionRetryWithProviderRequested(AGENT, WS, SECOND_PROVIDER);
      run.channel.put(first);
      run.channel.put(second);
      await expect(first.promise).resolves.toBeUndefined();
      await expect(second.promise).resolves.toBeUndefined();

      // The first provider's model is what went out on the first (and only
      // direct) send; the second click did not hijack it.
      expect(sentTurns()).toEqual([[AGENT, 'retry me', 'gpt-5-codex']]);
      expect(mocks.setModel).toHaveBeenNthCalledWith(1, AGENT, 'gpt-5-codex', WS, OTHER_PROVIDER);
      expect(mocks.setModel).toHaveBeenNthCalledWith(2, AGENT, 'claude-opus', WS, SECOND_PROVIDER);
      // Interleaving on the wire: switch(1) → send(1) → switch(2) → queue(2),
      // never switch(1) → switch(2) → send(1).
      const [switch1, switch2] = mocks.setModel.mock.invocationCallOrder;
      const [send1] = mocks.send.mock.invocationCallOrder;
      const [queue2] = mocks.queue.mock.invocationCallOrder;
      expect(switch1).toBeLessThan(send1);
      expect(send1).toBeLessThan(switch2);
      expect(switch2).toBeLessThan(queue2);
      expect(mocks.queue).toHaveBeenCalledTimes(1);
      expect(mocks.queue).toHaveBeenCalledWith(AGENT, 'retry me', { workspaceId: WS });
      expect(mocks.toastError).not.toHaveBeenCalled();
      run.task.cancel();
      await run.task.toPromise();
    });

    it("honours the user's configured model for the target provider (#4455)", async () => {
      // `model.providerDefaults` is where the user has already said which
      // model this provider should use — the same setting the model picker
      // and the daemon's creation-time chain honour. A failover that landed
      // on the provider's advertised default instead would silently override
      // an explicit preference.
      const run = harness(session(), undefined, undefined, {
        [OTHER_PROVIDER]: 'gpt-5-mini',
      });
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      run.channel.put(retry);
      await expect(retry.promise).resolves.toBeUndefined();

      // 'gpt-5-codex' is the catalog's isDefault row; the user's choice wins.
      expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-mini', WS, OTHER_PROVIDER);
      expect(sentTurns()).toEqual([[AGENT, 'retry me', 'gpt-5-mini']]);
      run.task.cancel();
      await run.task.toPromise();
    });

    it('ignores a configured model the provider no longer serves (#4455)', async () => {
      // A persisted id that has been renamed or retired must not reach
      // agent.setModel, which would reject it — fall back to the catalog.
      const run = harness(session(), undefined, undefined, {
        [OTHER_PROVIDER]: 'model-that-no-longer-exists',
      });
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      run.channel.put(retry);
      await expect(retry.promise).resolves.toBeUndefined();

      expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-codex', WS, OTHER_PROVIDER);
      run.task.cancel();
      await run.task.toPromise();
    });

    it('falls back to the first catalog row when no model is flagged default', async () => {
      mocks.getModelsForProvider.mockResolvedValue({
        models: [
          { value: 'gpt-5-mini', label: 'Mini' },
          { value: 'gpt-5-codex', label: 'Codex' },
        ],
      });
      const run = harness();
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      run.channel.put(retry);
      await expect(retry.promise).resolves.toBeUndefined();

      expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-mini', WS, OTHER_PROVIDER);
      run.task.cancel();
      await run.task.toPromise();
    });

    it.each([
      {
        mode: 'transport failure',
        result: { ok: false, error: 'IPC not available' },
        expected: 'IPC not available',
      },
      {
        mode: 'daemon rejection',
        result: { ok: true, data: { success: false, error: 'provider not installed' } },
        expected: 'provider not installed',
      },
    ])('does not redrive when setModel reports a $mode', async ({ result, expected }) => {
      mocks.setModel.mockResolvedValue(result);
      const run = harness();
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      await expect(
        (async () => {
          run.channel.put(retry);
          return retry.promise;
        })(),
      ).rejects.toThrow(expected);

      expect(
        run.dispatch.mock.calls.filter(
          ([action]) => action.type === agentSessionRetryLastMessageRequested.type,
        ),
      ).toHaveLength(0);
      expect(mocks.send).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
      run.task.cancel();
      await run.task.toPromise();
    });

    it.each([
      {
        mode: 'an empty catalog',
        setup: () => mocks.getModelsForProvider.mockResolvedValue({ models: [] }),
      },
      {
        mode: 'a failed catalog fetch',
        setup: () => mocks.getModelsForProvider.mockRejectedValue(new Error('models.list failed')),
      },
    ])('never calls setModel on $mode', async ({ setup }) => {
      setup();
      const run = harness();
      run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'retry me', options: {} }));

      const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
      run.channel.put(retry);
      // Resolves, not rejects: nothing was mutated, so this is a reported
      // no-op rather than a broken command.
      await expect(retry.promise).resolves.toBeUndefined();

      expect(mocks.setModel).not.toHaveBeenCalled();
      expect(
        run.dispatch.mock.calls.filter(
          ([action]) => action.type === agentSessionRetryLastMessageRequested.type,
        ),
      ).toHaveLength(0);
      await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
      run.task.cancel();
      await run.task.toPromise();
    });

    describe('error session redrives through agent.retry (intent-hq/intent#7226)', () => {
      // A turn started by a wake (PR monitor, hook, sibling agent) — or any
      // turn after an app reload — has no `lastAttemptedMessage`: that record
      // only exists for composer sends. The daemon, however, parked the
      // session in `error` with the failed message requeued at the queue
      // front, so `agent.retry` redrives it on the session's CURRENT model —
      // the one setModel just switched to. That holds for composer turns too.
      const errored = () => session({ status: AgentStatus.Error });
      const sessionStatus = (run: ReturnType<typeof harness>) =>
        selectAgentSession.select(run.state(), AGENT)?.status;

      it('switches provider, then redrives the requeued turn through agent.retry', async () => {
        mocks.agentRetry.mockResolvedValue({ ok: true, redriven: true, turnId: 'turn-1' });
        const run = harness(errored());
        run.dispatch(chatSendFailed(AGENT, 'usage limit'));

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        run.channel.put(retry);
        await expect(retry.promise).resolves.toBeUndefined();

        expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-codex', WS, OTHER_PROVIDER);
        expect(mocks.agentRetry).toHaveBeenCalledWith(AGENT, WS);
        // Switch BEFORE redrive, or the redrive runs on the exhausted provider.
        const [switched] = mocks.setModel.mock.invocationCallOrder;
        const [redriven] = mocks.agentRetry.mock.invocationCallOrder;
        expect(switched).toBeLessThan(redriven);
        // No client-side resend, and no "nothing to retry" dead end.
        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.toastInfo).not.toHaveBeenCalled();
        expect(mocks.toastError).not.toHaveBeenCalled();
        expect(selectChatError.select(run.state(), AGENT)).toBeNull();
        expect(sessionStatus(run)).toBe(AgentStatus.Pending);
        run.task.cancel();
        await run.task.toPromise();
      });

      it('redrives through agent.retry even when a composer message is on record', async () => {
        // The daemon requeued the failed message, so a renderer-side resend
        // would run the prompt twice — and the record may be a leftover from
        // an earlier composer turn rather than the turn that failed.
        mocks.agentRetry.mockResolvedValue({ ok: true, redriven: true });
        const run = harness(errored());
        run.setChat(chatLastAttemptedMessageSet(AGENT, { text: 'older prompt', options: {} }));

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        run.channel.put(retry);
        await expect(retry.promise).resolves.toBeUndefined();

        expect(mocks.setModel).toHaveBeenCalledWith(AGENT, 'gpt-5-codex', WS, OTHER_PROVIDER);
        expect(mocks.agentRetry).toHaveBeenCalledWith(AGENT, WS);
        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.queue).not.toHaveBeenCalled();
        expect(sessionStatus(run)).toBe(AgentStatus.Pending);
        run.task.cancel();
        await run.task.toPromise();
      });

      it('drops the stale failure when the agent was deleted', async () => {
        mocks.agentRetry.mockResolvedValue({ ok: false, notFound: true, error: 'not found' });
        const run = harness(errored());
        run.dispatch(chatSendFailed(AGENT, 'usage limit'));

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        run.channel.put(retry);
        await expect(retry.promise).resolves.toBeUndefined();

        expect(selectChatError.select(run.state(), AGENT)).toBeNull();
        expect(mocks.toastError).not.toHaveBeenCalled();
        run.task.cancel();
        await run.task.toPromise();
      });

      it('does not switch provider when the session is not in error', async () => {
        const run = harness();

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        run.channel.put(retry);
        await expect(retry.promise).resolves.toBeUndefined();

        // Nothing can be redriven, so moving the session would only leave it
        // on a different provider with nothing re-run.
        expect(mocks.getModelsForProvider).not.toHaveBeenCalled();
        expect(mocks.setModel).not.toHaveBeenCalled();
        expect(mocks.agentRetry).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledTimes(1));
        run.task.cancel();
        await run.task.toPromise();
      });

      it('reports nothing to retry when the daemon queue turned out empty', async () => {
        mocks.agentRetry.mockResolvedValue({ ok: true, redriven: false });
        const run = harness(errored());

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        run.channel.put(retry);
        await expect(retry.promise).resolves.toBeUndefined();

        expect(mocks.agentRetry).toHaveBeenCalledWith(AGENT, WS);
        expect(sessionStatus(run)).toBe(AgentStatus.RuntimeIdle);
        await vi.waitFor(() => expect(mocks.toastInfo).toHaveBeenCalledTimes(1));
        run.task.cancel();
        await run.task.toPromise();
      });

      it('keeps the failure visible and reports it when agent.retry fails', async () => {
        mocks.agentRetry.mockResolvedValue({ ok: false, error: 'Agent not in error status' });
        const run = harness(errored());
        run.dispatch(chatSendFailed(AGENT, 'usage limit'));

        const retry = agentSessionRetryWithProviderRequested(AGENT, WS, OTHER_PROVIDER);
        await expect(
          (async () => {
            run.channel.put(retry);
            return retry.promise;
          })(),
        ).rejects.toThrow('Agent not in error status');

        expect(mocks.send).not.toHaveBeenCalled();
        expect(selectChatError.select(run.state(), AGENT)).toBe('usage limit');
        await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalledTimes(1));
        run.task.cancel();
        await run.task.toPromise();
      });
    });
  });
});
