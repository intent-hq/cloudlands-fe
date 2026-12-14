/**
 * Pending Agent Q&A derivation (wire contract): a present daemon marker is
 * authoritative and persistent. When an old daemon omits the marker, the FE
 * matches its transcript-tail fallback: trailing system rows are transparent,
 * and only a question-bearing assistant row at the non-system tail pends.
 */
import { describe, expect, it } from 'vitest';
import {
  classifyPendingQuestionMarker,
  derivePendingQuestions,
  isQuestionSetAnsweredInQueue,
  sessionHasPendingQuestion,
  sessionPendingQuestions,
} from '../pending-questions';
import { buildAnswerMessageMetadata, getAnsweredQuestionsMessageIds } from '../answer-message';
import {
  deriveAgentHasPendingQuestion,
  deriveMarkedQuestionRecoveryState,
  deriveWizardPendingQuestions,
} from '../wizard-gate';
import { QUESTION_RESOURCE_MIME_TYPE } from '$shared/types/question-resource';
import type { AgentMessage, AgentSession, ContentBlock, QueuedMessage } from '$shared/types';
import { createCollection, addItem } from '@themislib/themis/utils/collections/collection-utils';
import type { StoreState } from '$store/renderer/types';
import { selectAgentIsRunning } from '$store/renderer/slices/agent-session/agent-session-selectors';

const QUESTION = {
  attachmentId: 'tar-abc123def456',
  header: 'Auth method',
  question: 'Which authentication method should the new endpoint use?',
  options: [
    { label: 'OAuth', description: 'Standard OAuth 2.0 flow' },
    { label: 'API key', description: 'Static key in header' },
  ],
  multiSelect: false,
};

function questionBlock(overrides: Partial<typeof QUESTION> = {}): ContentBlock {
  const q = { ...QUESTION, ...overrides };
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

function assistantMessage(
  blocks: ContentBlock[],
  overrides: Partial<AgentMessage> = {},
): AgentMessage {
  return {
    id: overrides.id ?? 'msg-assistant-1',
    role: 'assistant',
    contentBlocks: blocks,
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

function userMessage(id = 'msg-user-1'): AgentMessage {
  return {
    id,
    role: 'user',
    contentBlocks: [{ type: 'text', text: 'a reply' }],
    timestamp: new Date().toISOString(),
  };
}

function systemMessage(id = 'msg-system-1'): AgentMessage {
  return {
    id,
    role: 'system',
    contentBlocks: [{ type: 'text', text: 'interruption notice' }],
    timestamp: new Date().toISOString(),
  };
}

/** The wizard's answer message: tagged with the answered question set's id. */
function answerMessage(answeredQuestionsMessageId: string, id = 'msg-answer-1'): AgentMessage {
  return {
    id,
    role: 'user',
    contentBlocks: [{ type: 'text', text: 'Q: Auth method\nA: OAuth' }],
    timestamp: new Date().toISOString(),
    metadata: buildAnswerMessageMetadata(answeredQuestionsMessageId),
  } as unknown as AgentMessage;
}

/** A daemon queue entry as echoed by agent.queueMessage / agent.getQueue. */
function queuedMessage(
  messageMetadata: Record<string, unknown> | undefined,
  id = 'qm-1',
): QueuedMessage {
  return {
    id,
    content: 'Q: Auth method\nA: OAuth',
    queuedAt: new Date().toISOString(),
    position: 0,
    ...(messageMetadata !== undefined ? { messageMetadata } : {}),
  };
}

describe('classifyPendingQuestionMarker', () => {
  it('keeps absent, written-empty, and set markers distinct', () => {
    expect(classifyPendingQuestionMarker(undefined)).toEqual({ kind: 'absent' });
    expect(classifyPendingQuestionMarker('')).toEqual({ kind: 'cleared' });
    expect(classifyPendingQuestionMarker('msg-question')).toEqual({
      kind: 'set',
      messageId: 'msg-question',
    });
  });
});

describe('getAnsweredQuestionsMessageIds', () => {
  it('recognizes every answered question set inside a merged queue entry and transcript row', () => {
    const metadata = {
      fromPrincipalId: 'alice',
      mergedMessageMetadata: [
        null,
        buildAnswerMessageMetadata('question-one'),
        buildAnswerMessageMetadata('question-two'),
        buildAnswerMessageMetadata('question-one'),
      ],
    };
    expect(getAnsweredQuestionsMessageIds({ metadata })).toEqual(['question-one', 'question-two']);
    const queued: QueuedMessage = {
      id: 'survivor',
      content: 'hello\n\nanswers',
      position: 0,
      queuedAt: '2026-10-02T00:00:00Z',
      messageMetadata: metadata,
    };
    expect(isQuestionSetAnsweredInQueue([queued], 'question-one')).toBe(true);
    expect(isQuestionSetAnsweredInQueue([queued], 'question-two')).toBe(true);
    expect(isQuestionSetAnsweredInQueue([queued], 'other')).toBe(false);
  });

  it('reads the row metadata tag', () => {
    expect(getAnsweredQuestionsMessageIds(answerMessage('msg-a1'))).toEqual(['msg-a1']);
    expect(getAnsweredQuestionsMessageIds(userMessage())).toEqual([]);
    expect(getAnsweredQuestionsMessageIds(undefined)).toEqual([]);
  });

  it('falls back to a text block messageMetadata tag when the row is untagged', () => {
    const blockTagged = {
      id: 'msg-answer-block',
      role: 'user',
      contentBlocks: [
        {
          type: 'text',
          text: 'Q: Auth method\nA: OAuth',
          messageMetadata: buildAnswerMessageMetadata('msg-a1'),
        },
      ],
      timestamp: new Date().toISOString(),
    } as unknown as AgentMessage;
    expect(getAnsweredQuestionsMessageIds(blockTagged)).toEqual(['msg-a1']);

    const emptyId = {
      id: 'msg-answer-empty',
      role: 'user',
      contentBlocks: [
        {
          type: 'text',
          text: 'Q: Auth method\nA: OAuth',
          messageMetadata: { type: 'question_answers', answeredQuestionsMessageId: '' },
        },
      ],
      timestamp: new Date().toISOString(),
    } as unknown as AgentMessage;
    expect(getAnsweredQuestionsMessageIds(emptyId)).toEqual([]);
  });
});

describe('derivePendingQuestions', () => {
  it('derives questions from the last assistant message', () => {
    const msg = assistantMessage([
      { type: 'text', text: 'Some context first.' },
      questionBlock(),
      questionBlock({ attachmentId: 'tar-bbb222ccc333', header: 'Scope' }),
    ]);
    const pending = derivePendingQuestions([msg], false);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-assistant-1');
    expect(pending!.questions.map((q) => q.header)).toEqual(['Auth method', 'Scope']);
  });

  it('returns null while the agent is running (legacy fallback, no marker)', () => {
    const msg = assistantMessage([questionBlock()]);
    expect(derivePendingQuestions([msg], true)).toBeNull();
  });

  it('keeps a marked set pending while a later turn is running', () => {
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const transcript = [msg, userMessage('msg-u1')];
    expect(derivePendingQuestions(transcript, true, false, 'msg-a1')).toMatchObject({
      messageId: 'msg-a1',
    });
    const withStreamingReply = [
      ...transcript,
      assistantMessage([{ type: 'text', text: 'Working…' }], { id: 'msg-a2', isStreaming: true }),
    ];
    expect(derivePendingQuestions(withStreamingReply, true, false, 'msg-a1')).toMatchObject({
      messageId: 'msg-a1',
    });
  });

  it('returns null while the last assistant message is streaming', () => {
    const msg = assistantMessage([questionBlock()], { isStreaming: true });
    expect(derivePendingQuestions([msg], false)).toBeNull();
  });

  it('returns null while the MARKED message itself is still streaming', () => {
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1', isStreaming: true });
    expect(derivePendingQuestions([msg], true, false, 'msg-a1')).toBeNull();
    expect(derivePendingQuestions([msg], false, false, 'msg-a1')).toBeNull();
  });

  it('a tagged answer row hides a marked set before the daemon clears the marker', () => {
    // The optimistic answer row mirrors the wire tag; the marker is still set
    // until agent:updated lands, and the next turn is already active.
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const answered = [msg, answerMessage('msg-a1')];
    expect(derivePendingQuestions(answered, true, false, 'msg-a1')).toBeNull();
    expect(derivePendingQuestions(answered, false, false, 'msg-a1')).toBeNull();
    // An answer for a different set does not resolve this one.
    const otherAnswer = [msg, answerMessage('msg-other')];
    expect(derivePendingQuestions(otherAnswer, false, false, 'msg-a1')).toMatchObject({
      messageId: 'msg-a1',
    });
  });

  it('a queued tagged answer hides a marked set while the agent is still mid-turn', () => {
    // The wizard's answer was sent while the agent was responding: it rides
    // the daemon queue with its messageMetadata and is not in the transcript
    // yet. The set counts as answered from the moment it is queued.
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const queued = [queuedMessage(buildAnswerMessageMetadata('msg-a1'))];
    expect(derivePendingQuestions([msg], true, false, 'msg-a1', queued)).toBeNull();
    expect(derivePendingQuestions([msg], false, false, 'msg-a1', queued)).toBeNull();
    // A queued answer for a different set, or an untagged queued message,
    // does not resolve this one.
    expect(
      derivePendingQuestions([msg], false, false, 'msg-a1', [
        queuedMessage(buildAnswerMessageMetadata('msg-other')),
      ]),
    ).toMatchObject({ messageId: 'msg-a1' });
    expect(
      derivePendingQuestions([msg], false, false, 'msg-a1', [queuedMessage(undefined)]),
    ).toMatchObject({ messageId: 'msg-a1' });
    // Drain transition (daemon order: tagged row first, shrunk queue later):
    // the overlap state — row present AND entry still listed — and the
    // post-drain state — row present, queue empty, marker still set — both
    // stay hidden.
    const drained = [msg, answerMessage('msg-a1')];
    expect(derivePendingQuestions(drained, true, false, 'msg-a1', queued)).toBeNull();
    expect(derivePendingQuestions(drained, true, false, 'msg-a1', [])).toBeNull();
    expect(derivePendingQuestions(drained, false, false, 'msg-a1', [])).toBeNull();
  });

  it('a queued tagged answer hides the legacy (marker-less) tail set too', () => {
    // No daemon marker (legacy daemon): the transcript-tail fallback applies.
    // A tagged answer sitting in the queue for that tail row still counts
    // as answered; a mismatched or untagged entry does not.
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const queued = [queuedMessage(buildAnswerMessageMetadata('msg-a1'))];
    expect(derivePendingQuestions([msg], false, false, undefined, queued)).toBeNull();
    // The entry leaving the queue with no tagged transcript row re-surfaces it.
    expect(derivePendingQuestions([msg], false, false, undefined, [])).toMatchObject({
      messageId: 'msg-a1',
    });
    expect(
      derivePendingQuestions([msg], false, false, undefined, [
        queuedMessage(buildAnswerMessageMetadata('msg-other')),
      ]),
    ).toMatchObject({ messageId: 'msg-a1' });
    expect(
      derivePendingQuestions([msg], false, false, undefined, [queuedMessage(undefined)]),
    ).toMatchObject({ messageId: 'msg-a1' });
  });

  it('ends the legacy fallback at a later user row', () => {
    const msg = assistantMessage([questionBlock()]);
    expect(derivePendingQuestions([msg, userMessage()], false)).toBeNull();
  });

  it("ends the legacy fallback at the agent's later question-free reply", () => {
    const msg = assistantMessage([questionBlock()]);
    const later = [
      msg,
      userMessage('msg-u1'),
      assistantMessage([{ type: 'text', text: 'Sure, doing that.' }], { id: 'msg-a2' }),
    ];
    expect(derivePendingQuestions(later, false)).toBeNull();
  });

  it('ends the legacy fallback at any later user row', () => {
    const msg = assistantMessage([questionBlock()]);
    expect(derivePendingQuestions([msg, answerMessage('msg-assistant-1')], false)).toBeNull();
    expect(derivePendingQuestions([msg, answerMessage('msg-other')], false)).toBeNull();
  });

  it('a newer question-bearing assistant message supersedes the older set', () => {
    const older = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const newer = assistantMessage([questionBlock({ header: 'Second round' })], { id: 'msg-a2' });
    const pending = derivePendingQuestions([older, userMessage('msg-u1'), newer], false);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a2');
  });

  it('returns null when an optimistic pending user bubble is shown', () => {
    const msg = assistantMessage([questionBlock()]);
    expect(derivePendingQuestions([msg], false, true)).toBeNull();
  });

  it('returns null when the last assistant message has no question blocks', () => {
    const msg = assistantMessage([{ type: 'text', text: 'No questions here.' }]);
    expect(derivePendingQuestions([msg], false)).toBeNull();
    expect(derivePendingQuestions([], false)).toBeNull();
  });

  it('a question-less later assistant message ends the legacy fallback', () => {
    const earlier = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const later = assistantMessage([{ type: 'text', text: 'Done.' }], { id: 'msg-a2' });
    expect(derivePendingQuestions([earlier, userMessage(), later], false)).toBeNull();
  });

  it('collapses duplicate resource blocks to one question', () => {
    const msg = assistantMessage([questionBlock(), questionBlock()]);
    const pending = derivePendingQuestions([msg], false);
    expect(pending!.questions).toHaveLength(1);
  });

  it('re-surfaces unanswered questions on session restore (transcript-only derivation)', () => {
    // A restored session replays the same transcript: user asked, assistant
    // answered with trailing question blocks, no later user message. The
    // derivation must pend again with no persisted state involved.
    const restored: AgentMessage[] = [
      userMessage('msg-u0'),
      assistantMessage([{ type: 'text', text: 'Before I proceed:' }, questionBlock()], {
        id: 'msg-a1',
      }),
    ];
    const pending = derivePendingQuestions(restored, false);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a1');
    expect(pending!.questions[0].header).toBe('Auth method');
  });

  it('supports old-daemon payloads with the exact non-system tail fallback', () => {
    const msg = assistantMessage([questionBlock()], { id: 'msg-a1' });
    expect(derivePendingQuestions([msg, systemMessage()], false, false, undefined)).toMatchObject({
      messageId: 'msg-a1',
    });
    expect(
      derivePendingQuestions(
        [msg, systemMessage(), userMessage('msg-u1')],
        false,
        false,
        undefined,
      ),
    ).toBeNull();
    expect(
      derivePendingQuestions(
        [msg, systemMessage(), assistantMessage([{ type: 'text', text: 'Later reply.' }])],
        false,
        false,
        undefined,
      ),
    ).toBeNull();
  });

  it('an authoritative empty marker suppresses an old question after later messages', () => {
    const transcript = [
      assistantMessage([questionBlock()], { id: 'msg-a1' }),
      userMessage('msg-u1'),
      assistantMessage([{ type: 'text', text: 'First follow-up.' }], { id: 'msg-a2' }),
      userMessage('msg-u2'),
      assistantMessage([{ type: 'text', text: 'Second follow-up.' }], { id: 'msg-a3' }),
    ];
    expect(derivePendingQuestions(transcript, false, false, '')).toBeNull();
  });

  it('a non-empty marker permits only its matching question-bearing message', () => {
    const older = assistantMessage([questionBlock()], { id: 'msg-a1' });
    const newer = assistantMessage([questionBlock({ header: 'Second round' })], { id: 'msg-a2' });
    expect(derivePendingQuestions([older, newer], false, false, 'msg-a1')).toMatchObject({
      messageId: 'msg-a1',
    });
    expect(derivePendingQuestions([older, newer], false, false, 'msg-missing')).toBeNull();
  });
});

// ============================================================================
// Shared session predicate — marker × dismissal × in-tail/off-tail matrix
// ============================================================================

describe('sessionPendingQuestions / sessionHasPendingQuestion', () => {
  const questionTail: AgentMessage[] = [
    userMessage('msg-u0'),
    assistantMessage([{ type: 'text', text: 'One question:' }, questionBlock()], { id: 'msg-a1' }),
  ];
  // The marked row was paged out of the loaded tail; only later rows remain.
  const offTail: AgentMessage[] = [
    userMessage('msg-u5'),
    assistantMessage([{ type: 'text', text: 'Later reply.' }], { id: 'msg-a6' }),
  ];
  const idle = { isResponding: false, isStreaming: false, isProcessing: false };

  describe('marker absent (legacy fallback)', () => {
    it('pends the tail question while the agent is idle', () => {
      const session = makeStoredSession({ ...idle, messages: questionTail, metadata: {} });
      expect(sessionPendingQuestions(session)).toMatchObject({ messageId: 'msg-a1' });
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('is null while the own turn is active (isAgentRunningState)', () => {
      for (const flag of ['isResponding', 'isStreaming', 'isProcessing'] as const) {
        const session = makeStoredSession({ ...idle, [flag]: true, messages: questionTail });
        expect(sessionPendingQuestions(session)).toBeNull();
        expect(sessionHasPendingQuestion(session)).toBe(false);
      }
    });

    it('still pends while merely waiting on other agents (blocked wait is not running)', () => {
      const session = makeStoredSession({
        ...idle,
        isWaitingForOtherAgents: true,
        messages: questionTail,
      });
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('is false when the tail question was dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: questionTail,
        metadata: { dismissedQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('is false when the tail has no question row', () => {
      const session = makeStoredSession({ ...idle, messages: offTail });
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('is false when the question row is off-tail and dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: offTail,
        metadata: { dismissedQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });
  });

  describe("marker cleared ('')", () => {
    it('is false even when the tail still has a question row', () => {
      const session = makeStoredSession({
        ...idle,
        messages: questionTail,
        metadata: { pendingQuestionsMessageId: '' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('is false regardless of dismissal or tail contents', () => {
      expect(
        sessionHasPendingQuestion(
          makeStoredSession({
            ...idle,
            messages: questionTail,
            metadata: { pendingQuestionsMessageId: '', dismissedQuestionsMessageId: 'msg-a1' },
          }),
        ),
      ).toBe(false);
      expect(
        sessionHasPendingQuestion(
          makeStoredSession({
            ...idle,
            messages: offTail,
            metadata: { pendingQuestionsMessageId: '' },
          }),
        ),
      ).toBe(false);
    });

    it('is false when the question row is off-tail and dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: offTail,
        metadata: { pendingQuestionsMessageId: '', dismissedQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });
  });

  describe('marker set, marked message in tail', () => {
    it('pends when not dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: questionTail,
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toMatchObject({ messageId: 'msg-a1' });
      expect(sessionPendingQuestions(session)!.questions[0].header).toBe('Auth method');
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('stays pending while a later turn runs (marker is sticky)', () => {
      const session = makeStoredSession({
        isResponding: true,
        isStreaming: true,
        messages: [
          ...questionTail,
          userMessage('msg-wake'),
          assistantMessage([{ type: 'text', text: 'Handling…' }], {
            id: 'msg-a2',
            isStreaming: true,
          }),
        ],
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('is false when dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: questionTail,
        metadata: { pendingQuestionsMessageId: 'msg-a1', dismissedQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('a dismissal for a different message does not suppress', () => {
      const session = makeStoredSession({
        ...idle,
        messages: questionTail,
        metadata: { pendingQuestionsMessageId: 'msg-a1', dismissedQuestionsMessageId: 'msg-old' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('is false once a tagged answer row names the set', () => {
      const session = makeStoredSession({
        ...idle,
        messages: [...questionTail, answerMessage('msg-a1')],
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('is false while the marked row is still streaming', () => {
      const session = makeStoredSession({
        isResponding: true,
        messages: [
          userMessage('msg-u0'),
          assistantMessage([questionBlock()], { id: 'msg-a1', isStreaming: true }),
        ],
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });
  });

  describe('marker set, marked message off-tail (fail-closed)', () => {
    it('sessionPendingQuestions is null (no questions to render) but the predicate is true', () => {
      const session = makeStoredSession({
        ...idle,
        messages: offTail,
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionPendingQuestions(session)).toBeNull();
      expect(sessionHasPendingQuestion(session)).toBe(true);
    });

    it('stays true while a later turn runs and with an empty loaded tail', () => {
      expect(
        sessionHasPendingQuestion(
          makeStoredSession({
            isResponding: true,
            messages: offTail,
            metadata: { pendingQuestionsMessageId: 'msg-a1' },
          }),
        ),
      ).toBe(true);
      expect(
        sessionHasPendingQuestion(
          makeStoredSession({
            ...idle,
            messages: [],
            metadata: { pendingQuestionsMessageId: 'msg-a1' },
          }),
        ),
      ).toBe(true);
    });

    it('is false when dismissed', () => {
      const session = makeStoredSession({
        ...idle,
        messages: offTail,
        metadata: { pendingQuestionsMessageId: 'msg-a1', dismissedQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });

    it('is false once a tagged answer row in the tail names the set', () => {
      const session = makeStoredSession({
        ...idle,
        messages: [...offTail, answerMessage('msg-a1')],
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(false);
      // An answer for another set does not resolve this one.
      expect(
        sessionHasPendingQuestion(
          makeStoredSession({
            ...idle,
            messages: [...offTail, answerMessage('msg-other')],
            metadata: { pendingQuestionsMessageId: 'msg-a1' },
          }),
        ),
      ).toBe(true);
    });

    it('a marked row in the tail that is not an assistant question is not fail-closed pending', () => {
      // The marker names a row that IS loaded but carries no question — the
      // strict derivation owns that case and the off-tail rule must not
      // override it.
      const session = makeStoredSession({
        ...idle,
        messages: [userMessage('msg-u0'), userMessage('msg-a1')],
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      });
      expect(sessionHasPendingQuestion(session)).toBe(false);
    });
  });

  it('tolerates a session without a loaded transcript (AgentLite)', () => {
    const lite = makeStoredSession({ ...idle, metadata: { pendingQuestionsMessageId: 'msg-a1' } });
    delete (lite as Partial<AgentSession>).messages;
    expect(sessionPendingQuestions(lite)).toBeNull();
    expect(sessionHasPendingQuestion(lite)).toBe(true);
    delete (lite as Partial<AgentSession>).metadata;
    expect(sessionHasPendingQuestion(lite)).toBe(false);
  });
});

// ============================================================================
// Wizard gate — waiting on delegated agents (regression)
// ============================================================================

function makeStoredSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: 'agent-coordinator' as AgentSession['id'],
    backendSessionId: null,
    workspaceId: 'ws-1' as AgentSession['workspaceId'],
    name: 'Coordinator',
    status: 'idle' as AgentSession['status'],
    messages: [],
    createdAt: '2024-01-01T00:00:00.000Z',
    updatedAt: '2024-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function stateWith(session: AgentSession, queued: QueuedMessage[] = []): StoreState {
  const state = {
    agentSessions: { byAgentId: { [session.id]: session }, agentIdsByWorkspace: {} },
  } as unknown as StoreState;
  if (queued.length > 0) {
    state.agentQueue = {
      byAgentId: {
        [session.id]: {
          messages: queued.reduce(
            (collection, entry) => addItem(collection, entry),
            createCollection<QueuedMessage, 'id'>('id'),
          ),
          recentlyRemovedMessageIds: [],
          isHydrating: false,
          error: null,
        },
      },
    } as StoreState['agentQueue'];
  }
  return state;
}

describe('isQuestionSetAnsweredInQueue', () => {
  it('matches only a queued entry tagged for the given question set', () => {
    const tagged = queuedMessage(buildAnswerMessageMetadata('msg-a1'));
    expect(isQuestionSetAnsweredInQueue([tagged], 'msg-a1')).toBe(true);
    expect(isQuestionSetAnsweredInQueue([tagged], 'msg-other')).toBe(false);
    expect(isQuestionSetAnsweredInQueue([queuedMessage(undefined)], 'msg-a1')).toBe(false);
    expect(
      isQuestionSetAnsweredInQueue(
        [queuedMessage({ type: 'agent_message', fromAgentId: 'agent-x' })],
        'msg-a1',
      ),
    ).toBe(false);
    expect(isQuestionSetAnsweredInQueue([], 'msg-a1')).toBe(false);
  });
});

// The suite exercises the REAL production gate — deriveWizardPendingQuestions
// from ../wizard-gate, the same function ChatPanel.svelte calls — so reverting
// the gate to the broad running selector fails the regression test below.
describe('wizard gate while waiting on delegated agents', () => {
  const AGENT_ID = 'agent-coordinator';
  // Coordinator asked a question, ended its own turn, and is now paused on
  // delegated agents (daemon-owned isWaitingForOtherAgents flag).
  const waitingSession = makeStoredSession({
    isResponding: false,
    isStreaming: false,
    isProcessing: false,
    isWaitingForOtherAgents: true,
    metadata: { pendingQuestionsMessageId: 'msg-a1' },
  });
  const transcript: AgentMessage[] = [
    userMessage('msg-u0'),
    assistantMessage([{ type: 'text', text: 'Delegating; one question:' }, questionBlock()], {
      id: 'msg-a1',
    }),
  ];

  it('REGRESSION: questions pend while the agent only waits on other agents (own turn ended)', () => {
    const state = stateWith(waitingSession);
    // A settled peer wait is blocked waiting, not active work. The wizard must
    // remain available throughout this waiting window.
    expect(selectAgentIsRunning.select(state, AGENT_ID)).toBe(false);
    const pending = deriveWizardPendingQuestions(state, AGENT_ID, transcript);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a1');
    expect(pending!.questions[0].header).toBe('Auth method');
  });

  it('legacy (marker-less) sessions still suppress the wizard while the own turn is active', () => {
    expect(
      deriveWizardPendingQuestions(
        stateWith(makeStoredSession({ isResponding: true })),
        AGENT_ID,
        transcript,
      ),
    ).toBeNull();
    expect(
      deriveWizardPendingQuestions(
        stateWith(makeStoredSession({ isStreaming: true })),
        AGENT_ID,
        transcript,
      ),
    ).toBeNull();
  });

  it('STICKY: a marked set stays visible while a later automatic/user turn runs', () => {
    const runningLater = makeStoredSession({
      isResponding: true,
      isStreaming: true,
      metadata: { pendingQuestionsMessageId: 'msg-a1' },
    });
    const state = stateWith(runningLater);
    const laterTurn = [
      ...transcript,
      userMessage('msg-wake-report'),
      assistantMessage([{ type: 'text', text: 'Handling the report…' }], {
        id: 'msg-a2',
        isStreaming: true,
      }),
    ];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, laterTurn)).toMatchObject({
      messageId: 'msg-a1',
    });
  });

  it('STICKY: the marked message still streaming (asking turn in flight) suppresses the wizard', () => {
    const state = stateWith(
      makeStoredSession({
        isResponding: true,
        isStreaming: true,
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      }),
    );
    const asking = [
      transcript[0],
      assistantMessage([questionBlock()], { id: 'msg-a1', isStreaming: true }),
    ];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, asking)).toBeNull();
  });

  it('STICKY: the optimistic tagged answer row hides the wizard before the marker clears', () => {
    // Send flips the own-turn gate on and appends the tagged optimistic row;
    // the daemon's written clear (agent:updated) lands later.
    const state = stateWith(
      makeStoredSession({
        isResponding: true,
        isStreaming: true,
        metadata: { pendingQuestionsMessageId: 'msg-a1' },
      }),
    );
    const answered = [...transcript, answerMessage('msg-a1')];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, answered)).toBeNull();
  });

  it('STICKY: a tagged answer still in the daemon queue hides the wizard while the agent is mid-turn', () => {
    // The answer was sent while the agent was responding, so it went through
    // agent.queueMessage (with its messageMetadata) instead of the transcript.
    // The marker is still set; the wizard must not stay up until drain.
    const running = makeStoredSession({
      isResponding: true,
      isStreaming: true,
      metadata: { pendingQuestionsMessageId: 'msg-a1' },
    });
    const queued = [queuedMessage(buildAnswerMessageMetadata('msg-a1'))];
    expect(
      deriveWizardPendingQuestions(stateWith(running, queued), AGENT_ID, transcript),
    ).toBeNull();
    // The entry leaving the queue with no tagged transcript row (e.g. the
    // user removed it before drain) re-surfaces the set.
    expect(deriveWizardPendingQuestions(stateWith(running), AGENT_ID, transcript)).toMatchObject({
      messageId: 'msg-a1',
    });
    // Once drained, the tagged transcript row keeps it hidden.
    expect(
      deriveWizardPendingQuestions(stateWith(running), AGENT_ID, [
        ...transcript,
        answerMessage('msg-a1'),
      ]),
    ).toBeNull();
    // A queued answer for another set leaves this one pending.
    expect(
      deriveWizardPendingQuestions(
        stateWith(running, [queuedMessage(buildAnswerMessageMetadata('msg-other'))]),
        AGENT_ID,
        transcript,
      ),
    ).toMatchObject({ messageId: 'msg-a1' });
  });

  it('a trailing user message (e.g. delegated-agent wake report) no longer supersedes', () => {
    const state = stateWith(waitingSession);
    const withWake = [...transcript, userMessage('msg-wake-report')];
    const pending = deriveWizardPendingQuestions(state, AGENT_ID, withWake);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a1');
  });

  it('the wizard answer message (tagged) resolves the set', () => {
    const state = stateWith(
      makeStoredSession({
        ...waitingSession,
        metadata: { pendingQuestionsMessageId: '' },
      }),
    );
    const answered = [...transcript, answerMessage('msg-a1')];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, answered)).toBeNull();
  });

  it('an optimistic pending user bubble still suppresses the wizard', () => {
    const state = stateWith(waitingSession);
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript, true)).toBeNull();
  });
});

// ============================================================================
// Wizard gate — daemon-persisted question dismissal (agent.dismissQuestions)
// ============================================================================

describe('wizard gate honors the persisted dismissal marker', () => {
  const AGENT_ID = 'agent-coordinator';
  const idleSession = makeStoredSession({
    isResponding: false,
    isStreaming: false,
    isProcessing: false,
  });
  const transcript: AgentMessage[] = [
    userMessage('msg-u0'),
    assistantMessage([{ type: 'text', text: 'One question:' }, questionBlock()], {
      id: 'msg-a1',
    }),
  ];

  it('suppresses the wizard when metadata.dismissedQuestionsMessageId matches the pending message', () => {
    // The marker is persisted by the daemon (`agent.dismissQuestions`,
    // PROTOCOL §5.5) and rehydrated into session metadata — so the
    // suppression survives reload/rehydrate by construction: the gate reads
    // only rehydrated state, no transient component flag.
    const state = stateWith(
      makeStoredSession({
        ...idleSession,
        metadata: { dismissedQuestionsMessageId: 'msg-a1' },
      }),
    );
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toBeNull();
  });

  it('a NEWER question-bearing message (different id) pends despite an older dismissal', () => {
    const state = stateWith(
      makeStoredSession({
        ...idleSession,
        metadata: { dismissedQuestionsMessageId: 'msg-a1' },
      }),
    );
    const newer = [
      ...transcript,
      userMessage('msg-u1'),
      assistantMessage([questionBlock({ header: 'Second round' })], { id: 'msg-a2' }),
    ];
    const pending = deriveWizardPendingQuestions(state, AGENT_ID, newer);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a2');
  });

  it('no dismissal marker → questions pend normally', () => {
    const state = stateWith(idleSession);
    const pending = deriveWizardPendingQuestions(state, AGENT_ID, transcript);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a1');
  });

  it('a non-matching dismissal marker does not suppress', () => {
    const state = stateWith(
      makeStoredSession({
        ...idleSession,
        metadata: { dismissedQuestionsMessageId: 'msg-other' },
      }),
    );
    const pending = deriveWizardPendingQuestions(state, AGENT_ID, transcript);
    expect(pending).not.toBeNull();
    expect(pending!.messageId).toBe('msg-a1');
  });
});

describe('wizard gate honors the authoritative pending marker', () => {
  const AGENT_ID = 'agent-coordinator';
  const transcript: AgentMessage[] = [
    assistantMessage([questionBlock()], { id: 'msg-a1' }),
    userMessage('msg-u1'),
    assistantMessage([{ type: 'text', text: 'Later reply.' }], { id: 'msg-a2' }),
  ];

  it('uses the legacy tail rule for an old-daemon AgentLite without the marker field', () => {
    const state = stateWith(makeStoredSession({ metadata: {} }));
    const questionTail = [
      assistantMessage([questionBlock()], { id: 'msg-old-daemon-question' }),
      systemMessage(),
    ];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, questionTail)).toMatchObject({
      messageId: 'msg-old-daemon-question',
    });
    expect(
      deriveWizardPendingQuestions(state, AGENT_ID, [...questionTail, userMessage('msg-u1')]),
    ).toBeNull();
  });

  it('keeps an answered question hidden after rehydration with a written empty marker', () => {
    // The rehydrated transcript window no longer contains the older tagged
    // answer row. The written empty marker must still prevent resurrection.
    const rehydrated = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: '' } }),
    );
    expect(deriveWizardPendingQuestions(rehydrated, AGENT_ID, transcript)).toBeNull();
  });

  it('keeps a non-empty marker authoritative across later non-system rows', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-a1' } }),
    );
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toMatchObject({
      messageId: 'msg-a1',
    });
  });

  it('shows a newer marked question after an older set was cleared', () => {
    const newerTranscript = [
      ...transcript,
      assistantMessage([questionBlock({ header: 'Second round' })], { id: 'msg-a3' }),
    ];
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-a3' } }),
    );
    expect(deriveWizardPendingQuestions(state, AGENT_ID, newerTranscript)).toMatchObject({
      messageId: 'msg-a3',
    });
  });

  it('finds an older marked question in the canonical paged history segment', () => {
    const marked = assistantMessage([questionBlock()], { id: 'msg-old-question' });
    const state = stateWith(
      makeStoredSession({
        messages: transcript,
        metadata: { pendingQuestionsMessageId: marked.id },
      }),
    );
    state.agentSessions.historySegmentsByAgentId = {
      [AGENT_ID]: { messages: [marked], detachedFromTail: true, oldestReached: false },
    };
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toMatchObject({
      messageId: marked.id,
    });
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toBeNull();

    // Sticky across a running later turn; resolved by a tagged tail row.
    state.agentSessions.byAgentId[AGENT_ID] = makeStoredSession({
      messages: transcript,
      isResponding: true,
      metadata: { pendingQuestionsMessageId: marked.id },
    });
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toMatchObject({
      messageId: marked.id,
    });
    expect(
      deriveWizardPendingQuestions(state, AGENT_ID, [...transcript, answerMessage(marked.id)]),
    ).toBeNull();
  });

  it('resolves a history-only marked set from a tagged answer in a question-free tail', () => {
    // The marked row lives only in the paged segment; the live tail carries
    // no question-bearing row of its own.
    const marked = assistantMessage([questionBlock()], { id: 'msg-old-question' });
    const unanswered = [userMessage('msg-u9')];
    const state = stateWith(
      makeStoredSession({
        messages: unanswered,
        isResponding: true,
        metadata: { pendingQuestionsMessageId: marked.id },
      }),
    );
    state.agentSessions.historySegmentsByAgentId = {
      [AGENT_ID]: { messages: [marked], detachedFromTail: true, oldestReached: false },
    };
    expect(deriveWizardPendingQuestions(state, AGENT_ID, unanswered)).toMatchObject({
      messageId: marked.id,
    });
    expect(
      deriveWizardPendingQuestions(state, AGENT_ID, [...unanswered, answerMessage(marked.id)]),
    ).toBeNull();
    expect(
      deriveWizardPendingQuestions(state, AGENT_ID, [...unanswered, answerMessage('msg-other')]),
    ).toMatchObject({ messageId: marked.id });
  });

  it('keeps a recovered marked set visible across later turns until answered', () => {
    const state = stateWith(
      makeStoredSession({
        isResponding: true,
        metadata: { pendingQuestionsMessageId: 'msg-recovered' },
      }),
    );
    state.chatState = {
      byAgentId: {
        [AGENT_ID]: {
          pendingQuestionRecovery: {
            messageId: 'msg-recovered',
            status: 'found',
            questions: [QUESTION],
          },
        },
      },
    } as StoreState['chatState'];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toMatchObject({
      messageId: 'msg-recovered',
    });
    expect(
      deriveWizardPendingQuestions(state, AGENT_ID, [
        ...transcript,
        answerMessage('msg-recovered'),
      ]),
    ).toBeNull();
  });

  it('a queued tagged answer resolves a recovered marked set too', () => {
    const state = stateWith(
      makeStoredSession({
        isResponding: true,
        metadata: { pendingQuestionsMessageId: 'msg-recovered' },
      }),
      [queuedMessage(buildAnswerMessageMetadata('msg-recovered'))],
    );
    state.chatState = {
      byAgentId: {
        [AGENT_ID]: {
          pendingQuestionRecovery: {
            messageId: 'msg-recovered',
            status: 'found',
            questions: [QUESTION],
          },
        },
      },
    } as StoreState['chatState'];
    expect(deriveWizardPendingQuestions(state, AGENT_ID, transcript)).toBeNull();
  });

  it('keeps an authoritative marker fail-closed when recovery settles as not found', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-stale' } }),
    );
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toEqual({
      messageId: 'msg-stale',
      shouldRequest: true,
      loading: true,
    });
    state.chatState = {
      byAgentId: {
        [AGENT_ID]: {
          pendingQuestionRecovery: { messageId: 'msg-stale', status: 'not-found' },
        },
      },
    } as StoreState['chatState'];
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toEqual({
      messageId: 'msg-stale',
      shouldRequest: false,
      loading: true,
    });
  });

  it('keeps an exhausted current marker fail-closed until authoritative state changes', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-unavailable' } }),
    );
    state.chatState = {
      byAgentId: {
        [AGENT_ID]: {
          pendingQuestionRecovery: { messageId: 'msg-unavailable', status: 'error' },
        },
      },
    } as StoreState['chatState'];

    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toEqual({
      messageId: 'msg-unavailable',
      shouldRequest: false,
      loading: true,
    });

    state.agentSessions.byAgentId[AGENT_ID] = makeStoredSession({
      metadata: { pendingQuestionsMessageId: '' },
    });
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toBeNull();

    state.agentSessions.byAgentId[AGENT_ID] = makeStoredSession({
      metadata: { pendingQuestionsMessageId: 'msg-replacement' },
    });
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toEqual({
      messageId: 'msg-replacement',
      shouldRequest: true,
      loading: true,
    });

    delete state.agentSessions.byAgentId[AGENT_ID];
    expect(deriveMarkedQuestionRecoveryState(state, AGENT_ID)).toBeNull();
  });
});

// The indicator surfaces (AgentCard / PanelHeaderAgentAvatar / the sidebar)
// call deriveAgentHasPendingQuestion. Once the firehose no longer writes rows
// for agents without a standing chat subscription, an out-of-view agent's
// question row never reaches the local store — the daemon marker alone must
// light the badge.
describe('indicator predicate stays marker-driven for out-of-view agents', () => {
  const AGENT_ID = 'agent-coordinator';
  const marked = assistantMessage([questionBlock()], { id: 'msg-marked' });

  function recoveryState(
    state: StoreState,
    recovery: { messageId: string; status: string; questions?: (typeof QUESTION)[] },
  ): StoreState {
    state.chatState = {
      byAgentId: { [AGENT_ID]: { pendingQuestionRecovery: recovery } },
    } as StoreState['chatState'];
    return state;
  }

  it('pends on the marker alone when no transcript rows are stored', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
    );
    expect(deriveWizardPendingQuestions(state, AGENT_ID, [])).toBeNull();
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [])).toBe(true);
  });

  it('keeps pending while the marked message is not-found / exhausted (fail-closed)', () => {
    for (const status of ['not-found', 'error', 'loading']) {
      const state = recoveryState(
        stateWith(makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } })),
        { messageId: 'msg-marked', status },
      );
      expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [])).toBe(true);
    }
  });

  it('does not pend once the marker is dismissed', () => {
    const state = stateWith(
      makeStoredSession({
        metadata: {
          pendingQuestionsMessageId: 'msg-marked',
          dismissedQuestionsMessageId: 'msg-marked',
        },
      }),
    );
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [])).toBe(false);
  });

  it('does not pend once a tagged answer for the marker sits in the queue', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
      [queuedMessage(buildAnswerMessageMetadata('msg-marked'))],
    );
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [])).toBe(false);
    const otherAnswer = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
      [queuedMessage(buildAnswerMessageMetadata('msg-other'))],
    );
    expect(deriveAgentHasPendingQuestion(otherAnswer, AGENT_ID, [])).toBe(true);
  });

  it('does not pend once a tagged answer row for the marker is in the tail', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
    );
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [answerMessage('msg-marked')])).toBe(
      false,
    );
  });

  it('defers to the wizard gate when the marked message is present', () => {
    const state = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
    );
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [marked])).toBe(true);
    expect(
      deriveAgentHasPendingQuestion(state, AGENT_ID, [marked, answerMessage('msg-marked')]),
    ).toBe(false);
    // Marked message held in the paged history segment: still the gate's call.
    const segmented = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
    );
    segmented.agentSessions = {
      ...segmented.agentSessions,
      historySegmentsByAgentId: { [AGENT_ID]: { messages: [marked] } },
    } as unknown as StoreState['agentSessions'];
    expect(deriveAgentHasPendingQuestion(segmented, AGENT_ID, [userMessage('msg-u1')])).toBe(true);
    expect(deriveAgentHasPendingQuestion(segmented, AGENT_ID, [answerMessage('msg-marked')])).toBe(
      false,
    );
  });

  // The standing subscription closes mid-turn (chat went out of view while
  // the asking turn streamed text): `closeSubscription` keeps the row's
  // partial content and only settles its streaming flags, and the terminal
  // question resource never lands because the firehose writes no rows for an
  // uncovered agent. The daemon marker then names a row that IS cached
  // locally but lacks its question content — the marker must still light
  // the badge.
  it('pends on the marker when the cached marked row is a frozen partial without a question resource', () => {
    const frozenPartial = assistantMessage([{ type: 'text', text: 'Before I continue, ' }], {
      id: 'msg-marked',
      isStreaming: false,
      streamingComplete: true,
    });
    const state = stateWith(
      makeStoredSession({
        messages: [userMessage('msg-u1'), frozenPartial],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    expect(
      deriveWizardPendingQuestions(
        state,
        AGENT_ID,
        state.agentSessions.byAgentId[AGENT_ID].messages,
      ),
    ).toBeNull();
    expect(
      deriveAgentHasPendingQuestion(
        state,
        AGENT_ID,
        state.agentSessions.byAgentId[AGENT_ID].messages,
      ),
    ).toBe(true);
    // The same row reached only through the stored session (indicator called
    // with an empty tail) is still just a frozen partial.
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [])).toBe(true);
    // An empty terminal placeholder (a covered question-only turn finalized
    // before its §7.1 resource delta arrived) is no more authoritative.
    const placeholder = stateWith(
      makeStoredSession({
        messages: [assistantMessage([], { id: 'msg-marked', streamingComplete: true })],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    expect(deriveAgentHasPendingQuestion(placeholder, AGENT_ID, [])).toBe(true);
  });

  // A row the renderer settled itself is flagged `provisional`; the flag, not
  // the shape of its content, says it cannot speak for the marker. A flagged
  // marked row that does carry a question resource therefore still pends on
  // the marker, while the same row without the flag is the daemon-canonical
  // terminal row and resolves the marker into an actual question set.
  it('pends on the marker for a provisional marked row even when it carries a question resource', () => {
    const provisionalMarked = assistantMessage([questionBlock()], {
      id: 'msg-marked',
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const provisional = stateWith(
      makeStoredSession({
        messages: [userMessage('msg-u1'), provisionalMarked],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    expect(
      deriveAgentHasPendingQuestion(
        provisional,
        AGENT_ID,
        provisional.agentSessions.byAgentId[AGENT_ID].messages,
      ),
    ).toBe(true);
    expect(deriveAgentHasPendingQuestion(provisional, AGENT_ID, [])).toBe(true);

    const { provisional: _flag, ...canonicalMarked } = provisionalMarked;
    const canonical = stateWith(
      makeStoredSession({
        messages: [userMessage('msg-u1'), canonicalMarked],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    const canonicalMessages = canonical.agentSessions.byAgentId[AGENT_ID].messages;
    expect(deriveWizardPendingQuestions(canonical, AGENT_ID, canonicalMessages)).toEqual({
      messageId: 'msg-marked',
      questions: [QUESTION],
    });
    expect(deriveAgentHasPendingQuestion(canonical, AGENT_ID, canonicalMessages)).toBe(true);
  });

  it('keeps the dismissal / answer suppression for a frozen partial marked row', () => {
    const frozenPartial = assistantMessage([{ type: 'text', text: 'Before I continue, ' }], {
      id: 'msg-marked',
    });
    const dismissed = stateWith(
      makeStoredSession({
        messages: [frozenPartial],
        metadata: {
          pendingQuestionsMessageId: 'msg-marked',
          dismissedQuestionsMessageId: 'msg-marked',
        },
      }),
    );
    expect(deriveAgentHasPendingQuestion(dismissed, AGENT_ID, [frozenPartial])).toBe(false);
    const answeredInTail = stateWith(
      makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }),
    );
    expect(
      deriveAgentHasPendingQuestion(answeredInTail, AGENT_ID, [
        frozenPartial,
        answerMessage('msg-marked'),
      ]),
    ).toBe(false);
    const answeredInQueue = stateWith(
      makeStoredSession({
        messages: [frozenPartial],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
      [queuedMessage(buildAnswerMessageMetadata('msg-marked'))],
    );
    expect(deriveAgentHasPendingQuestion(answeredInQueue, AGENT_ID, [frozenPartial])).toBe(false);
  });

  it('pends when the marked row is present with unanswered questions and not when all are answered', () => {
    const state = stateWith(
      makeStoredSession({
        messages: [marked],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    expect(deriveAgentHasPendingQuestion(state, AGENT_ID, [marked])).toBe(true);
    expect(
      deriveAgentHasPendingQuestion(state, AGENT_ID, [marked, answerMessage('msg-marked')]),
    ).toBe(false);
    const answeredInQueue = stateWith(
      makeStoredSession({
        messages: [marked],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
      [queuedMessage(buildAnswerMessageMetadata('msg-marked'))],
    );
    expect(deriveAgentHasPendingQuestion(answeredInQueue, AGENT_ID, [marked])).toBe(false);
  });

  it('defers to the wizard gate when the marked set was recovered', () => {
    const pendingRecovered = recoveryState(
      stateWith(makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } })),
      { messageId: 'msg-marked', status: 'found', questions: [QUESTION] },
    );
    expect(deriveAgentHasPendingQuestion(pendingRecovered, AGENT_ID, [])).toBe(true);
    const answeredRecovered = recoveryState(
      stateWith(makeStoredSession({ metadata: { pendingQuestionsMessageId: 'msg-marked' } }), [
        queuedMessage(buildAnswerMessageMetadata('msg-marked')),
      ]),
      { messageId: 'msg-marked', status: 'found', questions: [QUESTION] },
    );
    expect(deriveAgentHasPendingQuestion(answeredRecovered, AGENT_ID, [])).toBe(false);
  });

  it('does not pend when the marker is cleared or absent', () => {
    const cleared = stateWith(makeStoredSession({ metadata: { pendingQuestionsMessageId: '' } }));
    expect(deriveAgentHasPendingQuestion(cleared, AGENT_ID, [])).toBe(false);
    expect(deriveAgentHasPendingQuestion(cleared, AGENT_ID, [marked])).toBe(false);
    const absent = stateWith(makeStoredSession());
    expect(deriveAgentHasPendingQuestion(absent, AGENT_ID, [])).toBe(false);
    expect(deriveAgentHasPendingQuestion(absent, AGENT_ID, [marked])).toBe(true);
    delete absent.agentSessions.byAgentId[AGENT_ID];
    expect(deriveAgentHasPendingQuestion(absent, AGENT_ID, [])).toBe(false);
  });

  it('restores a pending question wizard when an omitted resource stub is hydrated', () => {
    const stubbedMarked = assistantMessage(
      [
        { type: 'text', id: 'msg-marked:0', text: 'Audit update' },
        { type: 'resource', id: 'msg-marked:1', bodyOmitted: true },
      ],
      { id: 'msg-marked' },
    );
    const beforeHydration = stateWith(
      makeStoredSession({
        messages: [stubbedMarked],
        metadata: { pendingQuestionsMessageId: 'msg-marked' },
      }),
    );
    expect(deriveWizardPendingQuestions(beforeHydration, AGENT_ID, [stubbedMarked])).toBeNull();
    expect(deriveAgentHasPendingQuestion(beforeHydration, AGENT_ID, [stubbedMarked])).toBe(true);

    const afterHydration = {
      ...beforeHydration,
      chatState: {
        byAgentId: {
          [AGENT_ID]: {
            hydratedBlocks: {
              'msg-marked|msg-marked:1': {
                status: 'loaded' as const,
                seq: 1,
                block: { ...questionBlock(), id: 'msg-marked:1' },
              },
            },
          },
        },
      },
    } as unknown as StoreState;
    expect(deriveWizardPendingQuestions(afterHydration, AGENT_ID, [stubbedMarked])).toEqual({
      messageId: 'msg-marked',
      questions: [QUESTION],
    });
    expect(deriveAgentHasPendingQuestion(afterHydration, AGENT_ID, [stubbedMarked])).toBe(true);
  });

  it('holds the wizard until all omitted resource blocks resolve, including when one fails', () => {
    const secondQuestion = {
      attachmentId: 'tar-fedcba987654',
      header: 'Scope',
      question: 'Include backend hardening?',
      options: [
        { label: 'Yes', description: 'Include intentd' },
        { label: 'No', description: 'FE only' },
      ],
      multiSelect: false,
    };
    const twoOmitted = assistantMessage(
      [
        { type: 'text', id: 'msg-marked:0', text: 'Audit update' },
        { type: 'resource', id: 'msg-marked:1', bodyOmitted: true },
        { type: 'resource', id: 'msg-marked:2', bodyOmitted: true },
      ],
      { id: 'msg-marked' },
    );
    const baseSession = makeStoredSession({
      messages: [twoOmitted],
      metadata: { pendingQuestionsMessageId: 'msg-marked' },
    });
    const baseState = stateWith(baseSession);
    const withHydrated = (hydratedBlocks: Record<string, unknown>) =>
      ({
        ...baseState,
        chatState: { byAgentId: { [AGENT_ID]: { hydratedBlocks } } },
      }) as unknown as StoreState;

    expect(sessionHasPendingQuestion(baseSession)).toBe(true);
    expect(deriveWizardPendingQuestions(baseState, AGENT_ID, [twoOmitted])).toBeNull();
    expect(deriveAgentHasPendingQuestion(baseState, AGENT_ID, [twoOmitted])).toBe(true);

    // First question loads while the second is still in flight: wizard stays hidden, indicator stays lit.
    const firstLoadedSecondLoading = withHydrated({
      'msg-marked|msg-marked:1': {
        status: 'loaded',
        seq: 1,
        block: { ...questionBlock(QUESTION), id: 'msg-marked:1' },
      },
      'msg-marked|msg-marked:2': { status: 'loading', seq: 2 },
    });
    expect(
      deriveWizardPendingQuestions(firstLoadedSecondLoading, AGENT_ID, [twoOmitted]),
    ).toBeNull();
    expect(deriveAgentHasPendingQuestion(firstLoadedSecondLoading, AGENT_ID, [twoOmitted])).toBe(
      true,
    );

    // Second fails: still do not expose a partial 1-question wizard that would break on retry or skip Q2.
    const firstLoadedSecondFailed = withHydrated({
      'msg-marked|msg-marked:1': {
        status: 'loaded',
        seq: 1,
        block: { ...questionBlock(QUESTION), id: 'msg-marked:1' },
      },
      'msg-marked|msg-marked:2': { status: 'error', seq: 2, error: 'timeout' },
    });
    expect(
      deriveWizardPendingQuestions(firstLoadedSecondFailed, AGENT_ID, [twoOmitted]),
    ).toBeNull();
    expect(deriveAgentHasPendingQuestion(firstLoadedSecondFailed, AGENT_ID, [twoOmitted])).toBe(
      true,
    );

    // Second retries and succeeds: both questions surface atomically.
    const bothLoaded = withHydrated({
      'msg-marked|msg-marked:1': {
        status: 'loaded',
        seq: 1,
        block: { ...questionBlock(QUESTION), id: 'msg-marked:1' },
      },
      'msg-marked|msg-marked:2': {
        status: 'loaded',
        seq: 3,
        block: { ...questionBlock(secondQuestion), id: 'msg-marked:2' },
      },
    });
    expect(deriveWizardPendingQuestions(bothLoaded, AGENT_ID, [twoOmitted])).toEqual({
      messageId: 'msg-marked',
      questions: [QUESTION, secondQuestion],
    });
    expect(deriveAgentHasPendingQuestion(bothLoaded, AGENT_ID, [twoOmitted])).toBe(true);
  });
});
