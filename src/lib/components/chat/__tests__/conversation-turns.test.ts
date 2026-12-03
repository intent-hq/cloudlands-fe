import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  groupIntoTurns,
  getConversationTurnKey,
  hasOperationalAssistantMessageBoundary,
  hasOperationalAssistantTurnBoundary,
  hasToolOnlyAssistantMessageBoundary,
  hasToolOnlyAssistantTurnBoundary,
  indexConversationTurns,
  isOperationalOnlyAssistantMessage,
  isToolOnlyAssistantMessage,
} from '../conversation-turns';

const message = (id: string, role: AgentMessage['role'], type?: string): AgentMessage =>
  ({ id, role, contentBlocks: [], metadata: type ? { type } : undefined }) as AgentMessage;

const systemNotice = (id: string, kind: string): AgentMessage => ({
  ...message(id, 'system'),
  contentBlocks: [{ type: 'text', text: 'A persisted notice', meta: { kind } }],
});

describe('conversation turn indexing', () => {
  it('indexes effort notices with model/provider notices without counting them as assistant output', () => {
    const effort = {
      ...message('effort', 'system'),
      metadata: { type: 'effort_changed', from: 'medium', to: 'high' },
      contentBlocks: [{ type: 'text' as const, text: 'Effort changed from medium to high.' }],
    };
    const indexed = indexConversationTurns([
      {
        messages: [
          message('user', 'user'),
          message('model', 'system', 'model_changed'),
          effort,
          message('rehome', 'system', 'provider_rehomed'),
          message('reply', 'assistant'),
        ],
      },
    ]);
    const [turn] = indexed.groups[0].turns;
    expect(turn.noticeMessages.map(({ id }) => id)).toEqual(['model', 'effort', 'rehome']);
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual(['reply']);
    expect(turn.assistantMessages.map(({ id }) => id)).toEqual(['reply']);
    expect(indexed.turnKeyByMessageId.get('effort')).toBe('user');
  });

  it('keeps a quota failover notice between the failed attempt and its retry', () => {
    const [turn] = groupIntoTurns([
      message('user', 'user'),
      message('partial', 'assistant'),
      message('failover', 'system', 'provider_failover'),
      message('backup', 'assistant'),
    ]);
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual(['partial', 'failover', 'backup']);
    expect(turn.assistantMessages.map(({ id }) => id)).toEqual(['partial', 'backup']);
    expect(turn.noticeMessages).toEqual([]);
  });

  it('keeps every switch of a failover chain in transcript order', () => {
    const indexed = indexConversationTurns([
      {
        messages: [
          message('user', 'user'),
          message('a-partial', 'assistant'),
          message('a-to-b', 'system', 'provider_failover'),
          message('b-partial', 'assistant'),
          message('b-to-c', 'system', 'provider_failover'),
          message('c-reply', 'assistant'),
        ],
      },
    ]);
    const [turn] = indexed.groups[0].turns;
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual([
      'a-partial',
      'a-to-b',
      'b-partial',
      'b-to-c',
      'c-reply',
    ]);
    expect(turn.assistantMessages.map(({ id }) => id)).toEqual([
      'a-partial',
      'b-partial',
      'c-reply',
    ]);
    expect(turn.noticeMessages).toEqual([]);
    expect(indexed.turnKeyByMessageId.get('b-to-c')).toBe('user');
  });

  it('keeps a returned-home notice in transcript order and out of assistant output', () => {
    const [turn] = groupIntoTurns([
      message('user', 'user'),
      message('returned', 'system', 'provider_returned'),
      message('home-reply', 'assistant'),
    ]);
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual(['returned', 'home-reply']);
    expect(turn.assistantMessages.map(({ id }) => id)).toEqual(['home-reply']);
    expect(turn.noticeMessages).toEqual([]);
  });

  it('keeps the auto-unarchive notice between the archive turn and the message that unarchived it', () => {
    const turns = groupIntoTurns([
      message('archive-request', 'user'),
      message('archive-reply', 'assistant'),
      message('unarchived', 'system', 'auto_unarchived'),
      message('next-request', 'user'),
      message('next-reply', 'assistant'),
    ]);
    expect(turns.map((turn) => turn.userMessage?.id)).toEqual(['archive-request', 'next-request']);
    expect(turns[0].bodyMessages.map(({ id }) => id)).toEqual(['archive-reply', 'unarchived']);
    expect(turns[0].assistantMessages.map(({ id }) => id)).toEqual(['archive-reply']);
    expect(turns[1].bodyMessages.map(({ id }) => id)).toEqual(['next-reply']);
  });

  it('keeps an orphan auto-unarchive notice addressable when a history page begins with it', () => {
    const indexed = indexConversationTurns([
      { groupKey: 'older', messages: [message('unarchived', 'system', 'auto_unarchived')] },
    ]);
    expect(indexed.groups[0].turns[0].bodyMessages.map(({ id }) => id)).toEqual(['unarchived']);
    expect(indexed.turnKeyByMessageId.get('unarchived')).toBe('group-older-turn-0');
  });

  it('orders a failed return before the failover that follows it', () => {
    const [turn] = groupIntoTurns([
      message('user', 'user'),
      message('home-partial', 'assistant'),
      message('home-to-backup', 'system', 'provider_failover'),
      message('backup-reply', 'assistant'),
    ]);
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual([
      'home-partial',
      'home-to-backup',
      'backup-reply',
    ]);
  });

  it('keeps an orphan failover notice addressable when a history page begins with it', () => {
    const indexed = indexConversationTurns([
      { groupKey: 'older', messages: [message('failover', 'system', 'provider_failover')] },
    ]);
    const [turn] = indexed.groups[0].turns;
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual(['failover']);
    expect(turn.assistantMessages).toEqual([]);
    expect(indexed.turnKeyByMessageId.get('failover')).toBe('group-older-turn-0');
  });

  it('keeps an orphan effort notice addressable when a history page begins with it', () => {
    const indexed = indexConversationTurns([
      { groupKey: 'older', messages: [message('effort', 'system', 'effort_changed')] },
      { groupKey: 'tail', messages: [message('user', 'user')] },
    ]);
    expect(indexed.groups[0].turns[0].noticeMessages.map(({ id }) => id)).toEqual(['effort']);
    expect(indexed.groups[0].turns[0].assistantMessages).toEqual([]);
    expect(indexed.turnKeyByMessageId.get('effort')).toBe('group-older-turn-0');
    expect(indexed.globalIndexByTurnKey.get('user')).toBe(1);
  });

  it.each(['blocker-report', 'discussion-request', 'turn-failure', 'interruption'])(
    'keeps %s in transcript order without counting it as assistant output',
    (kind) => {
      const indexed = indexConversationTurns([
        {
          messages: [
            message('user', 'user'),
            message('before', 'assistant'),
            systemNotice('notice', kind),
            message('after', 'assistant'),
            message('next-user', 'user'),
          ],
        },
      ]);
      const turns = indexed.groups[0].turns;
      expect(turns).toHaveLength(2);
      expect(turns[0].bodyMessages?.map(({ id, role }) => [id, role])).toEqual([
        ['before', 'assistant'],
        ['notice', 'system'],
        ['after', 'assistant'],
      ]);
      expect(turns[0].assistantMessages.map(({ id }) => id)).toEqual(['before', 'after']);
      expect(turns[0].noticeMessages).toEqual([]);
      expect(indexed.turnKeyByMessageId.get('notice')).toBe('user');
      expect(indexed.globalIndexByTurnKey.get('next-user')).toBe(1);
    },
  );

  it.each(['blocker-report', 'discussion-request', 'turn-failure', 'interruption'])(
    'indexes an orphan %s notice in a standalone history group',
    (kind) => {
      const indexed = indexConversationTurns([
        { groupKey: 'older', messages: [systemNotice('notice', kind)] },
        { groupKey: 'tail', messages: [message('user', 'user')] },
      ]);
      expect(indexed.groups[0].turns[0]?.bodyMessages?.map(({ id }) => id)).toEqual(['notice']);
      expect(indexed.groups[0].turns[0]?.assistantMessages).toEqual([]);
      expect(indexed.turnKeyByMessageId.get('notice')).toBe('group-older-turn-0');
      expect(indexed.globalIndexByTurnKey.get('user')).toBe(1);
    },
  );

  it('groups orphan responses, user turns, assistants, and model notices once', () => {
    const messages = [
      message('orphan', 'assistant'),
      message('user-1', 'user'),
      message('assistant-1', 'assistant'),
      message('notice-1', 'system', 'model_changed'),
      message('ignored-system', 'system'),
      message('user-2', 'user'),
    ];

    const turns = groupIntoTurns(messages);
    expect(turns).toHaveLength(3);
    expect(turns[0].assistantMessages.map(({ id }) => id)).toEqual(['orphan']);
    expect(turns[1].userMessage?.id).toBe('user-1');
    expect(turns[1].assistantMessages.map(({ id }) => id)).toEqual(['assistant-1']);
    expect(turns[1].bodyMessages.map(({ id }) => id)).toEqual(['assistant-1']);
    expect(turns[1].noticeMessages.map(({ id }) => id)).toEqual(['notice-1']);
    expect(turns[2].userMessage?.id).toBe('user-2');
  });

  it('keeps the provider re-home notice before the turn body and indexes it (intent#5737)', () => {
    const rehome = {
      ...message('rehome', 'system', 'provider_rehomed'),
      contentBlocks: [{ type: 'text', text: 'gpt-5-codex (OpenAI Codex) is no longer available' }],
    } as AgentMessage;
    const indexed = indexConversationTurns([
      { messages: [message('user', 'user'), rehome, message('reply', 'assistant')] },
    ]);
    const [turn] = indexed.groups[0].turns;
    expect(turn.noticeMessages.map(({ id }) => id)).toEqual(['rehome']);
    expect(turn.bodyMessages.map(({ id }) => id)).toEqual(['reply']);
    expect(turn.assistantMessages.map(({ id }) => id)).toEqual(['reply']);
    expect(indexed.turnKeyByMessageId.get('rehome')).toBe('user');
  });

  it('indexes an orphan provider re-home notice in a standalone history group', () => {
    const indexed = indexConversationTurns([
      { groupKey: 'older', messages: [message('rehome', 'system', 'provider_rehomed')] },
      { groupKey: 'tail', messages: [message('user', 'user')] },
    ]);
    expect(indexed.groups[0].turns[0]?.noticeMessages.map(({ id }) => id)).toEqual(['rehome']);
    expect(indexed.groups[0].turns[0]?.userMessage).toBeNull();
    expect(indexed.turnKeyByMessageId.get('rehome')).toBe('group-older-turn-0');
    expect(indexed.globalIndexByTurnKey.get('user')).toBe(1);
  });

  it('builds stable global and per-message indexes from the grouped turns', () => {
    const first = {
      label: 'Today',
      messages: [message('user-1', 'user'), message('assistant-1', 'assistant')],
    };
    const second = { label: 'Yesterday', messages: [message('orphan-2', 'assistant')] };

    const indexed = indexConversationTurns([first, second]);
    expect(indexed.groups.map(({ turns }) => turns.length)).toEqual([1, 1]);
    expect(indexed.globalIndexByTurnKey.get('user-1')).toBe(0);
    expect(indexed.globalIndexByTurnKey.get('group-1-turn-0')).toBe(1);
    expect(indexed.turnKeyByMessageId.get('assistant-1')).toBe('user-1');
    expect(indexed.turnKeyByMessageId.get('orphan-2')).toBe('group-1-turn-0');
  });

  it('classifies only visible tool-only assistant boundaries', () => {
    const toolMessage = (id: string) =>
      ({
        ...message(id, 'assistant'),
        contentBlocks: [
          { type: 'tool_use', id: `${id}-tool`, name: 'view', input: { path: 'src/a.ts' } },
          { type: 'tool_result', id: `${id}-result`, tool_use_id: `${id}-tool`, output: 'ok' },
          { type: 'text', text: '   ' },
        ],
      }) as AgentMessage;
    const first = toolMessage('tool-a');
    const second = toolMessage('tool-b');
    const prose = {
      ...message('prose', 'assistant'),
      contentBlocks: [{ type: 'text', text: 'Visible prose' }],
    } as AgentMessage;

    expect(isToolOnlyAssistantMessage(first)).toBe(true);
    expect(hasToolOnlyAssistantMessageBoundary(first, second)).toBe(true);
    expect(hasToolOnlyAssistantMessageBoundary(first, prose)).toBe(false);
    expect(hasToolOnlyAssistantMessageBoundary(message('user', 'user'), second)).toBe(false);
  });

  it('compacts assistant-only turn boundaries but not user or notice boundaries', () => {
    const tool = (id: string) =>
      ({
        ...message(id, 'assistant'),
        contentBlocks: [{ type: 'tool_use', id, name: 'view', input: { path: 'src/a.ts' } }],
      }) as AgentMessage;
    const [current, next] = groupIntoTurns([tool('a'), tool('b')]);

    expect(hasToolOnlyAssistantTurnBoundary(current, next)).toBe(true);
    expect(
      hasToolOnlyAssistantTurnBoundary(current, { ...next, userMessage: message('u', 'user') }),
    ).toBe(false);
    expect(
      hasToolOnlyAssistantTurnBoundary(current, {
        ...next,
        noticeMessages: [message('n', 'system', 'model_changed')],
      }),
    ).toBe(false);
    const [withNotice] = groupIntoTurns([
      message('user', 'user'),
      tool('a'),
      systemNotice('notice', 'blocker-report'),
    ]);
    expect(hasToolOnlyAssistantTurnBoundary(withNotice, next)).toBe(false);
  });

  it('compacts operational-only tool and reasoning turn boundaries without compacting prose', () => {
    const tool = {
      ...message('tool', 'assistant'),
      contentBlocks: [
        { type: 'tool_use', id: 'tool-call', name: 'view', input: { path: 'src/a.ts' } },
        { type: 'tool_result', id: 'result', tool_use_id: 'tool-call', output: 'ok' },
      ],
    } as AgentMessage;
    const reasoning = {
      ...message('reasoning', 'assistant'),
      contentBlocks: [{ type: 'thinking', id: 'thinking', text: 'Inspect the result' }],
    } as AgentMessage;
    const prose = {
      ...message('prose', 'assistant'),
      contentBlocks: [{ type: 'text', text: 'Visible prose' }],
    } as AgentMessage;
    const turn = (assistant: AgentMessage) => groupIntoTurns([assistant])[0];

    expect(isOperationalOnlyAssistantMessage(tool)).toBe(true);
    expect(isOperationalOnlyAssistantMessage(reasoning)).toBe(true);
    expect(isOperationalOnlyAssistantMessage(prose)).toBe(false);
    expect(hasOperationalAssistantMessageBoundary(tool, reasoning)).toBe(true);
    expect(hasOperationalAssistantMessageBoundary(reasoning, tool)).toBe(true);
    expect(hasOperationalAssistantMessageBoundary(tool, prose)).toBe(false);
    expect(hasOperationalAssistantTurnBoundary(turn(tool), turn(reasoning))).toBe(true);
    expect(hasOperationalAssistantTurnBoundary(turn(reasoning), turn(tool))).toBe(true);
    expect(hasOperationalAssistantTurnBoundary(turn(tool), turn(prose))).toBe(false);
    expect(
      hasOperationalAssistantTurnBoundary(turn(tool), turn(systemNotice('notice', 'interruption'))),
    ).toBe(false);
  });

  it('counts thinking the renderer shows as prose as prose when reasoningAsText is on', () => {
    const tool = {
      ...message('tool', 'assistant'),
      contentBlocks: [{ type: 'tool_use', id: 'tool-call', name: 'view', input: {} }],
    } as AgentMessage;
    const update = {
      ...message('update', 'assistant'),
      contentBlocks: [{ type: 'thinking', id: 'thinking', text: 'Found it; fixing now.' }],
    } as AgentMessage;
    const legacyUpdate = {
      ...message('legacy', 'assistant'),
      contentBlocks: [{ type: 'thinking', id: 'thinking', text: '', content: 'Legacy update' }],
    } as AgentMessage;
    const emptyThinking = {
      ...message('empty', 'assistant'),
      contentBlocks: [{ type: 'thinking', id: 'thinking', text: '  ' }],
    } as AgentMessage;
    const turn = (assistant: AgentMessage) => groupIntoTurns([assistant])[0];

    expect(isOperationalOnlyAssistantMessage(update, true)).toBe(false);
    expect(isOperationalOnlyAssistantMessage(legacyUpdate, true)).toBe(false);
    expect(isOperationalOnlyAssistantMessage(emptyThinking, true)).toBe(true);
    expect(isOperationalOnlyAssistantMessage(update)).toBe(true);
    expect(hasOperationalAssistantMessageBoundary(tool, update, true)).toBe(false);
    expect(hasOperationalAssistantMessageBoundary(tool, update)).toBe(true);
    expect(hasOperationalAssistantTurnBoundary(turn(tool), turn(legacyUpdate), true)).toBe(false);
    expect(hasOperationalAssistantTurnBoundary(turn(tool), turn(emptyThinking), true)).toBe(true);
  });

  it('keeps consecutive notices while excluding unknown and non-system notice lookalikes', () => {
    const turns = groupIntoTurns([
      message('user', 'user'),
      systemNotice('first', 'blocker-report'),
      systemNotice('second', 'discussion-request'),
      systemNotice('unknown', 'unrecognized-kind'),
      { ...systemNotice('error', 'turn-failure'), role: 'error' },
      message('assistant', 'assistant'),
    ]);
    expect(turns[0].bodyMessages.map(({ id }) => id)).toEqual(['first', 'second', 'assistant']);
    expect(turns[0].assistantMessages.map(({ id }) => id)).toEqual(['assistant']);
  });
});

describe('human-response turn grouping', () => {
  it('keeps automatic wakes and assistant continuations under one human question', () => {
    const messages = [
      message('human', 'user'),
      message('first', 'assistant'),
      message('hook', 'user', 'hook_wake'),
      message('second', 'assistant'),
      message('event', 'user', 'event_notification'),
      message('third', 'assistant'),
      message('next-human', 'user'),
    ];
    const turns = groupIntoTurns(messages, { humanResponse: true });
    expect(turns).toHaveLength(2);
    expect(turns[0].userMessage?.id).toBe('human');
    expect(turns[0].bodyMessages.map(({ id }) => id)).toEqual([
      'first',
      'hook',
      'second',
      'event',
      'third',
    ]);
    expect(turns[0].assistantMessages.map(({ id }) => id)).toEqual(['first', 'second', 'third']);
    expect(turns[1].userMessage?.id).toBe('next-human');
    expect(groupIntoTurns(messages)).toHaveLength(4);
  });

  it('coalesces orphan assistant continuations and keeps automatic-only history addressable', () => {
    const turns = groupIntoTurns(
      [
        message('first', 'assistant'),
        message('wake', 'user', 'pr_monitor_wake'),
        message('second', 'assistant'),
      ],
      { humanResponse: true },
    );
    expect(turns).toHaveLength(1);
    expect(turns[0].userMessage).toBeNull();
    expect(turns[0].bodyMessages.map(({ id }) => id)).toEqual(['first', 'wake', 'second']);
    const indexed = indexConversationTurns(
      [{ messages: [message('only', 'user', 'script_monitor_wake')] }],
      { humanResponse: true },
    );
    expect(indexed.turnKeyByMessageId.has('only')).toBe(true);
  });

  it('carries a response across contiguous date groups and indexes all messages exactly once', () => {
    const groups = [
      { groupKey: 'day-one', messages: [message('human', 'user'), message('first', 'assistant')] },
      { groupKey: 'empty-day', messages: [] },
      {
        groupKey: 'day-two',
        messages: [
          message('wake', 'user', 'hook_wake'),
          message('second', 'assistant'),
          message('next-human', 'user'),
        ],
      },
    ];
    const indexed = indexConversationTurns(groups, { humanResponse: true });
    expect(indexed.groups.map(({ turns }) => turns.length)).toEqual([1, 0, 1]);
    expect(indexed.groups[0].turns[0].bodyMessages.map(({ id }) => id)).toEqual([
      'first',
      'wake',
      'second',
    ]);
    expect([...indexed.turnKeyByMessageId]).toEqual([
      ['human', 'human'],
      ['first', 'human'],
      ['wake', 'human'],
      ['second', 'human'],
      ['next-human', 'next-human'],
    ]);
    expect([...indexed.globalIndexByTurnKey]).toEqual([
      ['human', 0],
      ['next-human', 1],
    ]);
    expect(groups[0].messages).toHaveLength(2);
  });

  it('does not carry responses over an unloaded history gap', () => {
    const indexed = indexConversationTurns(
      [
        {
          groupKey: 'history',
          messages: [message('human', 'user'), message('first', 'assistant')],
        },
        {
          groupKey: 'tail',
          messages: [message('wake', 'user', 'hook_wake'), message('second', 'assistant')],
        },
      ],
      { humanResponse: true, historyGapBeforeGroupIndex: 1 },
    );
    expect(indexed.groups.map(({ turns }) => turns.length)).toEqual([1, 1]);
    expect(indexed.turnKeyByMessageId.get('first')).toBe('human');
    expect(indexed.turnKeyByMessageId.get('second')).not.toBe('human');
    expect(indexed.turnKeyByMessageId.get('wake')).toBe(indexed.turnKeyByMessageId.get('second'));
  });

  it('honors explicit human provenance even when block metadata retains an old wake', () => {
    const human = {
      ...message('real-human', 'user'),
      metadata: { fromPrincipalId: 'human-id' },
      contentBlocks: [{ type: 'text', text: 'Continue', messageMetadata: { type: 'hook_wake' } }],
    } as AgentMessage;
    const turns = groupIntoTurns([message('first', 'user'), message('reply', 'assistant'), human], {
      humanResponse: true,
    });
    expect(turns.map(({ userMessage }) => userMessage?.id)).toEqual(['first', 'real-human']);
  });
});

describe('stable orphan human-response keys', () => {
  for (const hasHuman of [false, true]) {
    it(`does not reuse another response's natural key after a human boundary is revealed (human=${hasHuman})`, () => {
      const prefix = hasHuman ? [message('human', 'user')] : [];
      const original = indexConversationTurns(
        [
          {
            messages: [
              ...prefix,
              message('before', 'assistant'),
              message('wake', 'user', 'hook_wake'),
              message('after', 'assistant'),
            ],
          },
        ],
        { humanResponse: true },
      );
      const split = indexConversationTurns(
        [
          {
            messages: [
              ...prefix,
              message('before', 'assistant'),
              message('wake', 'user'),
              message('after', 'assistant'),
            ],
          },
        ],
        { humanResponse: true, previousResponseKeys: original.turnKeyByMessageId },
      );
      expect(split.globalIndexByTurnKey.size).toBe(2);
      expect(split.turnKeyByMessageId.get('before')).not.toBe(
        split.turnKeyByMessageId.get('after'),
      );
      expect(split.turnKeyByMessageId.get('wake')).toBe(split.turnKeyByMessageId.get('after'));
      expect(split.turnKeyByMessageId.get('after')).toBe(original.turnKeyByMessageId.get('after'));
    });
  }

  it('retains the displayed response while older automatic rows and its human input arrive', () => {
    const tail = [message('wake', 'user', 'hook_wake'), message('answer', 'assistant')];
    const original = indexConversationTurns([{ messages: tail }], { humanResponse: true });
    const loaded = indexConversationTurns(
      [{ messages: [message('human', 'user'), message('older', 'assistant')] }, { messages: tail }],
      {
        humanResponse: true,
        previousResponseKeys: original.turnKeyByMessageId,
      },
    );
    const key = original.turnKeyByMessageId.get('answer');
    expect(loaded.turnKeyByMessageId.get('answer')).toBe(key);
    expect(loaded.turnKeyByMessageId.get('human')).toBe(key);
    expect(
      getConversationTurnKey(loaded.groups[0].turns[0], undefined, 0, 0, {
        humanResponse: true,
      }),
    ).toBe(key);
  });

  it('keeps the latest mounted response when a gap joins two partial responses', () => {
    const groups = [
      { messages: [message('old', 'assistant')] },
      { messages: [message('latest', 'assistant')] },
    ];
    const separated = indexConversationTurns(groups, {
      humanResponse: true,
      historyGapBeforeGroupIndex: 1,
    });
    const joined = indexConversationTurns(groups, {
      humanResponse: true,
      previousResponseKeys: separated.turnKeyByMessageId,
    });
    expect(joined.turnKeyByMessageId.get('latest')).toBe(
      separated.turnKeyByMessageId.get('latest'),
    );
    expect(new Set(joined.turnKeyByMessageId.values()).size).toBe(1);
  });

  it('uses the first source id even when a notice precedes assistant output', () => {
    const [turn] = groupIntoTurns(
      [message('notice-first', 'system', 'model_changed'), message('assistant-later', 'assistant')],
      { humanResponse: true },
    );
    expect(getConversationTurnKey(turn, 'older', 0, 0, { humanResponse: true })).toBe(
      'response-notice-first',
    );
    expect(getConversationTurnKey(turn, 'renamed-date', 7, 3, { humanResponse: true })).toBe(
      'response-notice-first',
    );
    expect(getConversationTurnKey(turn, 'older', 0, 0)).toBe('group-older-turn-0');
  });

  it('preserves orphan indexes when older date groups are prepended across a gap', () => {
    const tail = { messages: [message('orphan', 'assistant')] };
    const original = indexConversationTurns([tail], { humanResponse: true });
    const prepended = indexConversationTurns(
      [{ messages: [message('older-human', 'user')] }, tail],
      { humanResponse: true, historyGapBeforeGroupIndex: 1 },
    );
    expect(original.turnKeyByMessageId.get('orphan')).toBe('response-orphan');
    expect(prepended.turnKeyByMessageId.get('orphan')).toBe(
      original.turnKeyByMessageId.get('orphan'),
    );
    const indexedTurn = prepended.groups[1].turns[0];
    expect(getConversationTurnKey(indexedTurn, undefined, 1, 0, { humanResponse: true })).toBe(
      'response-orphan',
    );
  });
});

describe('advisory wake folding in the turn index', () => {
  const advisory = (id: string): AgentMessage =>
    ({
      id,
      role: 'user',
      contentBlocks: [],
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:idle'],
        childExternallyWaiting: true,
        waitingOnPrMonitors: [{ monitorId: 'm', repo: 'acme/app', prNumber: 779 }],
        events: [{ type: 'agent:idle', timestamp: '', data: { agentId: 'agent-a' } }],
      },
    }) as unknown as AgentMessage;

  it('renders one row per run and maps folded ids to the surviving turn', () => {
    const indexed = indexConversationTurns([
      { messages: [advisory('a1'), advisory('a2'), advisory('a3')] },
    ]);
    expect(indexed.groups[0].turns.map((turn) => turn.userMessage?.id)).toEqual(['a3']);
    expect(indexed.groups[0].turns[0].foldedMessages?.map(({ id }) => id)).toEqual(['a1', 'a2']);
    expect([...indexed.globalIndexByTurnKey.keys()]).toEqual(['a3']);
    expect(indexed.turnKeyByMessageId.get('a1')).toBe('a3');
    expect(indexed.turnKeyByMessageId.get('a2')).toBe('a3');
  });

  it('never folds across date groups and keeps the divider anchor visible', () => {
    const acrossDays = indexConversationTurns([
      { messages: [advisory('d1')] },
      { messages: [advisory('d2')] },
    ]);
    expect(acrossDays.groups.map((group) => group.turns.length)).toEqual([1, 1]);

    const anchored = indexConversationTurns(
      [{ messages: [advisory('a1'), advisory('a2'), advisory('a3')] }],
      { keepMessageId: 'a2' },
    );
    expect(anchored.groups[0].turns.map((turn) => turn.userMessage?.id)).toEqual(['a2', 'a3']);
  });
});
