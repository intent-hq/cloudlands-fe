import { admitLegacyPrincipal } from '../../../../../test/fixtures/principal-state';
/**
 * Agent Q&A answer-submission wire tests (spec "Wire contract"):
 *
 * 1. Exact `agent.sendMessage` request shape — completing the wizard sends
 *    ONE plain-text user message of flattened `Q:`/`A:` pairs (multi-select
 *    comma-joined, free-form `(Other) `-prefixed, skips as `(skipped)`)
 *    tagged with `messageMetadata { type: "question_answers",
 *    answeredQuestionsMessageId }`, driven through the REAL store + chat-send
 *    middleware + agent-send with only the BackendTransport seam
 *    mocked (PROTOCOL.md §5.5 payloads).
 * 2. PROTOCOL-shaped transcripts drive the wizard transitions: pending
 *    before the tagged answer message exists, resolved (wizard closed,
 *    composer restored) once it does — while a plain untagged user message
 *    leaves the set pending — including session-restore rehydration in both
 *    states. Questions are wizard-only: they never render in the transcript.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { backendRequestMock } = vi.hoisted(() => ({
  backendRequestMock: vi.fn(),
}));
vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: backendRequestMock,
    backendSubscribe: vi.fn(async () => ({})),
    backendUnsubscribe: vi.fn(async () => {}),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
    detectLiveStateCapability: vi.fn(async () => false),
    isBackendAvailable: () => true,
    BackendError: class BackendError extends Error {},
  }),
);

import { fireEvent, render, screen } from '@testing-library/svelte';
import { store as appStore } from '$store/renderer/store';
import { setWorkspaceEntity } from '$store/renderer/slices/workspace/workspace-slice';
import {
  bulkUpsertSessions,
  clearAllSessions,
  agentSessionRetryLastMessageRequested,
} from '$store/renderer/slices/agent-session/agent-session-slice';
import { agentMutationSaga } from '$store/renderer/slices/agent-session/sagas/agent-mutation-saga';
import {
  sendMessage,
  chatQueueProcessingReceived,
  chatSendFailed,
  chatReset,
} from '$store/renderer/slices/chat-state/chat-state-slice';
import { replaceAgentQueue } from '$store/renderer/slices/agent-queue/agent-queue-slice';
import { chatSendSaga } from '$store/renderer/slices/chat-state/sagas/chat-send-saga';
import QuestionWizard from '../QuestionWizard.svelte';
import { submitChatMessage } from '$features/agent/chat-submission';
import {
  buildAnswerMessageMetadata,
  buildAnswerSubmission,
  flattenAnswersToMessage,
  getAnsweredQuestionsMessageIds,
  type QuestionAnswer,
} from '../answer-message';
import { derivePendingQuestions } from '../pending-questions';
import { QUESTION_RESOURCE_MIME_TYPE, type Question } from '$shared/types/question-resource';
import { AgentStatus } from '$shared/types';
import type { AgentMessage, AgentSession, ContentBlock, Workspace } from '$shared/types';

const WS = 'c6df5dce-f8c6-44fe-8a2d-227a8815f2af';
const AGENT = 'agent-373f33d3-0a26-4b8b-9ecf-f114bfa47df4';

const SINGLE: Question = {
  attachmentId: 'tar-aaa111bbb222',
  header: 'Token storage',
  question: 'Where should refresh tokens persist?',
  options: [
    { label: 'OS keychain', description: 'Keytar via safeStorage.' },
    { label: 'Encrypted file', description: 'AES-256 blob.' },
  ],
  multiSelect: false,
};

const MULTI: Question = {
  attachmentId: 'tar-ccc333ddd444',
  header: 'Scope',
  question: 'Which surfaces should the new auth flow cover?',
  options: [
    { label: 'Desktop app', description: 'Primary surface.' },
    { label: 'CLI', description: 'Headless login.' },
    { label: 'Web dashboard', description: 'Old cookie flow.' },
  ],
  multiSelect: true,
};

const LAST: Question = {
  attachmentId: 'tar-eee555fff666',
  header: 'Migration',
  question: 'Migrate existing sessions or force re-login?',
  options: [{ label: 'Migrate silently' }, { label: 'Force re-login' }],
  multiSelect: false,
};

/** Question resource block exactly as chat.subscribe delivers it (PROTOCOL §7.1). */
function questionBlock(q: Question): ContentBlock {
  return {
    type: 'resource',
    resource: {
      uri: `intent-question://${q.attachmentId}`,
      name: q.header,
      mimeType: QUESTION_RESOURCE_MIME_TYPE,
      text: JSON.stringify(q),
    },
  } as unknown as ContentBlock;
}

function assistantMessage(blocks: ContentBlock[], id = 'msg-a1'): AgentMessage {
  return {
    id,
    role: 'assistant',
    contentBlocks: blocks,
    timestamp: new Date().toISOString(),
  } as AgentMessage;
}

function userMessage(text: string, id = 'msg-u1'): AgentMessage {
  return {
    id,
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: new Date().toISOString(),
  } as AgentMessage;
}

/** The wizard's answer message as it lands in the transcript: text + tag. */
function answerMessage(
  text: string,
  answeredQuestionsMessageId: string,
  id = 'msg-u1',
): AgentMessage {
  return {
    ...userMessage(text, id),
    metadata: buildAnswerMessageMetadata(answeredQuestionsMessageId),
  } as AgentMessage;
}

function answer(question: Question, partial: Partial<QuestionAnswer> = {}): QuestionAnswer {
  return { question, selectedLabels: [], freeText: '', skipped: false, ...partial };
}

describe('flattenAnswersToMessage (wire contract format)', () => {
  it('flattens answers into blank-line-separated Q:/A: pairs (spec example)', () => {
    const flattened = flattenAnswersToMessage([
      answer(
        { ...SINGLE, question: 'Which authentication method should the new endpoint use?' },
        { selectedLabels: ['OAuth'] },
      ),
      answer(
        { ...SINGLE, question: 'Which database?' },
        { freeText: 'Use both, key for internal' },
      ),
      answer({ ...SINGLE, question: 'Deploy target?' }, { skipped: true }),
    ]);
    expect(flattened).toBe(
      'Q: Which authentication method should the new endpoint use?\n' +
        'A: OAuth\n' +
        '\n' +
        'Q: Which database?\n' +
        'A: (Other) Use both, key for internal\n' +
        '\n' +
        'Q: Deploy target?\n' +
        'A: (skipped)',
    );
  });

  it('comma-joins multi-select answers and appends the (Other) free-form reply', () => {
    const flattened = flattenAnswersToMessage([
      answer(MULTI, { selectedLabels: ['Desktop app', 'CLI'], freeText: 'and the docs site' }),
    ]);
    expect(flattened).toBe(`Q: ${MULTI.question}\nA: Desktop app, CLI, (Other) and the docs site`);
  });

  it('reports an empty non-skipped answer as (skipped)', () => {
    expect(flattenAnswersToMessage([answer(SINGLE)])).toBe(`Q: ${SINGLE.question}\nA: (skipped)`);
  });
});

/** Daemon agent projection exactly as `agent.get` returns it for a fresh agent. */
const daemonPendingAgent = {
  id: AGENT,
  workspaceId: WS,
  name: 'Coordinator',
  nameExplicitlySet: true,
  status: 'pending',
  provider: 'auggie',
  model: 'opus4.7',
  isActive: false,
  isProcessing: false,
  isResponding: false,
  isStreaming: false,
  isWaitingOnTool: false,
  isWaitingForOtherAgents: false,
  waitingForAgentIds: [],
  messageCount: 0,
  metadata: { isBackground: false },
  createdAt: '2026-07-03T14:35:35.924892Z',
  updatedAt: '2026-07-03T14:35:35.924892Z',
  lastActivity: '2026-07-03T14:35:35.924892Z',
};

function workspace(): Workspace {
  return {
    id: WS,
    myRole: 'owner',
    title: 'intent',
    branch: 'main',
    status: 'active',
    path: '/Users/clement/src/intent',
    repositoryPath: '/Users/clement/src/intent',
    createdAt: '2026-06-24T13:18:22.961Z',
    updatedAt: '2026-06-24T13:18:22.961Z',
    changesets: [],
    timeline: [],
    conversationInfo: [],
  } as unknown as Workspace;
}

describe('wizard completion → agent.sendMessage wire shape', () => {
  let stopChatSendSaga: (() => void) | undefined;
  let stopAgentMutationSaga: (() => void) | undefined;

  beforeAll(() => {
    appStore.init();
    stopAgentMutationSaga = appStore.runSaga(agentMutationSaga);
    stopChatSendSaga = appStore.runSaga(chatSendSaga);
  });
  afterAll(() => {
    stopChatSendSaga?.();
    stopAgentMutationSaga?.();
    stopChatSendSaga = undefined;
    stopAgentMutationSaga = undefined;
    appStore.dispose();
  });
  beforeEach(() => {
    admitLegacyPrincipal();
    backendRequestMock.mockReset();
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'agent.get') return { agent: daemonPendingAgent };
      if (method === 'agent.sendMessage') {
        return { success: true, queued: false, messageId: 'm-1' };
      }
      return {};
    });
    appStore.dispatch(setWorkspaceEntity(workspace()));
    appStore.dispatch(
      bulkUpsertSessions([
        {
          id: AGENT,
          backendSessionId: null,
          workspaceId: WS,
          name: 'Coordinator',
          status: AgentStatus.Pending,
          messages: [
            assistantMessage([questionBlock(SINGLE), questionBlock(MULTI), questionBlock(LAST)]),
          ],
          createdAt: '2026-07-03T14:35:35.924Z',
          updatedAt: '2026-07-03T14:35:35.924Z',
        } as unknown as AgentSession,
      ]),
    );
  });
  afterEach(() => {
    appStore.dispatch(clearAllSessions());
    appStore.dispatch(chatReset(AGENT));
  });

  it('submits pasted images in question order with attachment counts and answer metadata', async () => {
    let placed = 0;
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'agent.get') return { agent: daemonPendingAgent };
      if (method === 'file.placeAttachment')
        return {
          attachmentId: `image-${++placed}`,
          fileName: 'image.png',
          path: '.intent/attachments/image.png',
          size: 5,
          mimeType: 'image/png',
        };
      if (method === 'agent.sendMessage')
        return { success: true, queued: false, messageId: 'm-images' };
      return {};
    });
    render(QuestionWizard, {
      props: {
        questions: [SINGLE, LAST],
        onComplete: (answers: QuestionAnswer[]) =>
          submitChatMessage(appStore, AGENT, {
            wsId: WS,
            ...buildAnswerSubmission(answers, 'msg-a1'),
          }),
      },
    });
    for (const [index, files] of [['first'], ['second', 'third']].entries()) {
      const input = screen.getAllByPlaceholderText('Or type your own answer…').at(-1)!;
      if (index === 0) await fireEvent.input(input, { target: { value: 'See screenshot' } });
      await fireEvent.paste(input, {
        clipboardData: {
          items: files.map((name) => ({
            kind: 'file',
            type: 'image/png',
            getAsFile: () => new File([name], `${name}.png`, { type: 'image/png' }),
          })),
        },
      });
      await screen.findByRole('button', { name: `Remove ${files.at(-1)}.png` });
      await fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    }
    await vi.waitFor(
      () => {
        expect(
          backendRequestMock.mock.calls.filter(([method]) => method === 'agent.sendMessage'),
        ).toHaveLength(1);
      },
      { interval: 50 },
    );
    const placementCalls = backendRequestMock.mock.calls.filter(
      ([method]) => method === 'file.placeAttachment',
    );
    expect(
      placementCalls.map(([, params]) => ({
        workspaceId: params.workspaceId,
        data: params.data,
        mimeType: params.mimeType,
      })),
    ).toEqual([
      { workspaceId: WS, data: 'Zmlyc3Q=', mimeType: 'image/png' },
      { workspaceId: WS, data: 'c2Vjb25k', mimeType: 'image/png' },
      { workspaceId: WS, data: 'dGhpcmQ=', mimeType: 'image/png' },
    ]);
    const sendCall = backendRequestMock.mock.calls.find(
      ([method]) => method === 'agent.sendMessage',
    )!;
    expect(sendCall[1]).toMatchObject({
      agentId: AGENT,
      workspaceId: WS,
      content: `Q: ${SINGLE.question}\nA: (Other) See screenshot [1 image attached]\n\nQ: ${LAST.question}\nA: (Other) [2 images attached]`,
      imageBlocks: [
        { type: 'image', attachmentId: 'image-1', mimeType: 'image/png' },
        { type: 'image', attachmentId: 'image-2', mimeType: 'image/png' },
        { type: 'image', attachmentId: 'image-3', mimeType: 'image/png' },
      ],
      messageMetadata: { type: 'question_answers', answeredQuestionsMessageId: 'msg-a1' },
    });
    expect(appStore.state.chatState.byAgentId[AGENT].error).toBeNull();
  });

  it('retries a merged queued turn with both question-answer contributions on the wire', async () => {
    const first = buildAnswerMessageMetadata('question-one');
    const second = buildAnswerMessageMetadata('question-two');
    const canonicalMetadata = {
      ...first,
      fromPrincipalId: 'principal-owner',
      mergedMessageMetadata: [first, second],
    };
    const merged = {
      id: 'merged-answer',
      turnId: 'merged-answer',
      position: 0,
      queuedAt: '2026-10-02T00:00:00Z',
      content: 'Q: Storage\nA: Keychain\n\nQ: Scope\nA: Desktop',
      messageMetadata: canonicalMetadata,
    };
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'agent.queueMessage')
        return { success: true, turnId: merged.id, queuedMessage: merged };
      if (method === 'agent.get') return { agent: daemonPendingAgent };
      if (method === 'agent.sendMessage')
        return { success: true, queued: false, messageId: 'retried-answer' };
      return {};
    });
    const session = appStore.state.agentSessions.byAgentId[AGENT];
    appStore.dispatch(
      bulkUpsertSessions([
        { ...session, isStreaming: true, isProcessing: true, isResponding: true },
      ]),
    );
    appStore.dispatch(
      sendMessage(AGENT, { wsId: WS, text: 'Q: Scope\nA: Desktop', messageMetadata: second }),
    );
    await vi.waitFor(
      () => {
        expect(
          appStore.state.chatState.byAgentId[AGENT]?.queuedRetryRecords[merged.id]?.record.text,
        ).toBe(merged.content);
      },
      { interval: 50 },
    );
    expect(
      backendRequestMock.mock.calls.find(([method]) => method === 'agent.queueMessage'),
    ).toEqual([
      'agent.queueMessage',
      { agentId: AGENT, workspaceId: WS, content: 'Q: Scope\nA: Desktop', messageMetadata: second },
    ]);
    // The real processing/failure reducers promote the queued record used by Try again.
    appStore.dispatch(chatQueueProcessingReceived(AGENT, merged.turnId));
    appStore.dispatch(replaceAgentQueue(AGENT, [], WS));
    appStore.dispatch(
      bulkUpsertSessions([
        { ...session, isStreaming: false, isProcessing: false, isResponding: false },
      ]),
    );
    appStore.dispatch(chatSendFailed(AGENT, 'provider failed', merged.turnId));
    await appStore.dispatch(agentSessionRetryLastMessageRequested(AGENT, WS));
    const retryCall = backendRequestMock.mock.calls.find(
      ([method]) => method === 'agent.sendMessage',
    );
    expect(retryCall).toEqual([
      'agent.sendMessage',
      {
        agentId: AGENT,
        workspaceId: WS,
        content: merged.content,
        model: 'opus4.7',
        contextReferences: undefined,
        imageBlocks: undefined,
        fileBlocks: undefined,
        noteIds: undefined,
        stdinContext: undefined,
        priority: undefined,
        assistantMessageId: expect.any(String),
        userAppMessageId: expect.any(String),
        assistantAppMessageId: expect.any(String),
        messageMetadata: canonicalMetadata,
      },
    ]);
    expect(getAnsweredQuestionsMessageIds({ metadata: retryCall![1].messageMetadata })).toEqual([
      'question-one',
      'question-two',
    ]);
    expect(appStore.state.chatState.byAgentId[AGENT].error).toBeNull();
  });

  it('sends ONE flattened plain-text user message tagged with the answer metadata', async () => {
    // Questions come off a PROTOCOL-shaped transcript, exactly as ChatPanel
    // derives them for the wizard.
    const pending = derivePendingQuestions(
      [assistantMessage([questionBlock(SINGLE), questionBlock(MULTI), questionBlock(LAST)])],
      false,
    );
    expect(pending).not.toBeNull();

    // onComplete mirrors ChatPanel's handleQuestionWizardComplete glue:
    // flatten, then dispatch through the ordinary send path.
    render(QuestionWizard, {
      props: {
        questions: pending!.questions,
        onComplete: (answers: QuestionAnswer[]) => {
          appStore.dispatch(
            sendMessage(AGENT, {
              wsId: WS,
              text: flattenAnswersToMessage(answers),
              messageMetadata: buildAnswerMessageMetadata(pending!.messageId),
            }),
          );
        },
      },
    });

    // Q1 single-select: advances on selection.
    await fireEvent.click(screen.getByText('OS keychain'));
    // Q2 multi-select: toggle two options, add an (Other) reply, Continue.
    await fireEvent.click(screen.getByText('Desktop app'));
    await fireEvent.click(screen.getByText('CLI'));
    await fireEvent.input(screen.getAllByPlaceholderText('Or type your own answer…').at(-1)!, {
      target: { value: 'and the docs site' },
    });
    await fireEvent.click(screen.getByRole('button', { name: /continue/i }));
    // Q3 final single-select: one option click completes and sends immediately.
    await fireEvent.click(screen.getByText('Force re-login'));

    // The send path is a fire-and-forget middleware chain (dynamic imports +
    // pre-send transcript hydration) that can exceed the 1s default timeout
    // under CI load — see intent-hq/monorepo#1619.
    await vi.waitFor(
      () => {
        expect(backendRequestMock.mock.calls.map((c) => c[0])).toContain('agent.sendMessage');
      },
      { interval: 50 },
    );

    const sendCall = backendRequestMock.mock.calls.find((c) => c[0] === 'agent.sendMessage')!;
    const params = sendCall[1] as Record<string, unknown>;
    expect(params.agentId).toBe(AGENT);
    expect(params.workspaceId).toBe(WS);
    // The EXACT flattened text — nothing prepended or appended.
    expect(params.content).toBe(
      `Q: ${SINGLE.question}\n` +
        'A: OS keychain\n' +
        '\n' +
        `Q: ${MULTI.question}\n` +
        'A: Desktop app, CLI, (Other) and the docs site\n' +
        '\n' +
        `Q: ${LAST.question}\n` +
        'A: Force re-login',
    );
    // The structured answer tag naming the question set being resolved —
    // exactly and only these two fields (PROTOCOL §5.5 `messageMetadata`).
    expect(params.messageMetadata).toEqual({
      type: 'question_answers',
      answeredQuestionsMessageId: 'msg-a1',
    });
    expect(params).not.toHaveProperty('metadata');
    // Exactly ONE send for the whole question set.
    expect(backendRequestMock.mock.calls.filter((c) => c[0] === 'agent.sendMessage')).toHaveLength(
      1,
    );
  });

  it('queues the tagged answer via agent.queueMessage while the agent is responding', async () => {
    // The asking turn ended and the daemon wrote the marker, but a later
    // turn is now active: the ordinary send path routes to the queue, and
    // the answer tag must ride the agent.queueMessage params (§5.5) so the
    // daemon resolves the set when the entry drains.
    backendRequestMock.mockImplementation(async (method: string) => {
      if (method === 'agent.queueMessage') {
        return {
          success: true,
          turnId: 'turn-queued',
          queuedMessage: {
            id: 'qm-1',
            content: `Q: ${SINGLE.question}\nA: OS keychain`,
            queuedAt: '2026-07-03T14:36:00.000Z',
            position: 0,
            messageMetadata: buildAnswerMessageMetadata('msg-a1'),
          },
        };
      }
      return {};
    });
    appStore.dispatch(
      bulkUpsertSessions([
        {
          id: AGENT,
          backendSessionId: null,
          workspaceId: WS,
          name: 'Coordinator',
          status: AgentStatus.Active,
          isStreaming: true,
          isProcessing: true,
          isResponding: true,
          messages: [assistantMessage([questionBlock(SINGLE)])],
          metadata: { pendingQuestionsMessageId: 'msg-a1' },
          createdAt: '2026-07-03T14:35:35.924Z',
          updatedAt: '2026-07-03T14:35:35.924Z',
        } as unknown as AgentSession,
      ]),
    );
    const pending = derivePendingQuestions(
      [assistantMessage([questionBlock(SINGLE)])],
      true,
      false,
      'msg-a1',
    );
    expect(pending).not.toBeNull();

    render(QuestionWizard, {
      props: {
        questions: pending!.questions,
        onComplete: (answers: QuestionAnswer[]) => {
          appStore.dispatch(
            sendMessage(AGENT, {
              wsId: WS,
              text: flattenAnswersToMessage(answers),
              messageMetadata: buildAnswerMessageMetadata(pending!.messageId),
            }),
          );
        },
      },
    });
    await fireEvent.click(screen.getByText('OS keychain'));

    await vi.waitFor(
      () => {
        expect(backendRequestMock.mock.calls.map((c) => c[0])).toContain('agent.queueMessage');
      },
      { interval: 50 },
    );

    const queueCall = backendRequestMock.mock.calls.find((c) => c[0] === 'agent.queueMessage')!;
    expect(queueCall[1]).toEqual({
      workspaceId: WS,
      agentId: AGENT,
      content: `Q: ${SINGLE.question}\nA: OS keychain`,
      messageMetadata: { type: 'question_answers', answeredQuestionsMessageId: 'msg-a1' },
    });
    expect(backendRequestMock.mock.calls.map((c) => c[0])).not.toContain('agent.sendMessage');
  });
});

describe('marker-compatible wizard transitions', () => {
  const questionMsg = assistantMessage([questionBlock(SINGLE), questionBlock(MULTI)]);
  const answerText = flattenAnswersToMessage([
    answer(SINGLE, { selectedLabels: ['OS keychain'] }),
    answer(MULTI, { skipped: true }),
  ]);

  it('uses the marker to persist across chatter and the written clear after an answer', () => {
    expect(derivePendingQuestions([questionMsg], false)).not.toBeNull();
    expect(
      derivePendingQuestions(
        [questionMsg, userMessage('unrelated', 'msg-u1')],
        false,
        false,
        'msg-a1',
      ),
    ).not.toBeNull();
    expect(
      derivePendingQuestions([questionMsg, answerMessage(answerText, 'msg-a1')], false, false, ''),
    ).toBeNull();
  });

  it('session restore re-presents unanswered questions but not answered ones', () => {
    // Restored transcript WITHOUT the answer message: questions pend again
    // (no draft persistence — derivation reads only the transcript).
    const unanswered: AgentMessage[] = [userMessage('kick off', 'msg-u0'), questionMsg];
    const pending = derivePendingQuestions(unanswered, false);
    expect(pending).not.toBeNull();
    expect(pending!.questions.map((q) => q.header)).toEqual(['Token storage', 'Scope']);

    // An old daemon omits the marker, so any later user row ends the legacy
    // transcript-tail fallback. A new daemon also supplies the written clear.
    const answered: AgentMessage[] = [
      userMessage('kick off', 'msg-u0'),
      questionMsg,
      answerMessage(answerText, 'msg-a1', 'msg-u2'),
    ];
    expect(derivePendingQuestions(answered, false)).toBeNull();
    expect(derivePendingQuestions(answered, false, false, '')).toBeNull();
  });
});
