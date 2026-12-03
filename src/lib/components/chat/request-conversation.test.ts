import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  projectRequestConversation,
  type RequestConversationPresentation,
  type RequestWakePresentation,
} from './request-conversation';

type RequestPresentation = RequestConversationPresentation['requests'][number];
type RequestConversationItem = RequestConversationPresentation['items'][number];

const message = (id: string, role: AgentMessage['role'], text: string): AgentMessage => ({
  id,
  role,
  timestamp: '2026-11-06T12:00:00.000Z',
  contentBlocks: [{ type: 'text', text }],
});

const request = (id: string, status: RequestPresentation['status'] = 'in-progress') => ({
  id,
  prompt: message(id, 'user', `Request ${id}`),
  status,
});

const status = (
  id: string,
  requestId: string,
  summary: string,
): Extract<RequestWakePresentation, { state: 'status' }> => ({
  kind: 'wake',
  id,
  requestId,
  state: 'status',
  source: 'Export agent',
  timestamp: '2026-11-06T12:02:00.000Z',
  summary,
  message: message(id, 'user', summary),
});

const project = (
  items: RequestConversationItem[],
  requests: RequestPresentation[] = [request('current')],
  extra: Partial<RequestConversationPresentation> = {},
) => projectRequestConversation({ activeRequestId: 'current', requests, items, ...extra });

describe('request conversation presentation', () => {
  it('combines a quiet run into one row and updates its count and latest status on append', () => {
    const first = status('first', 'current', 'Checking types.');
    const second = status('second', 'current', 'One fix remains.');
    const initial = project([first]);
    const appended = project([first, second]);

    expect(initial.turns[0].rows).toHaveLength(1);
    expect(appended.turns[0].rows).toHaveLength(1);
    expect(appended.turns[0].rows[0]).toMatchObject({
      kind: 'background',
      id: initial.turns[0].rows[0].id,
      latestStatus: 'One fix remains.',
      wakes: [first, second],
    });
  });

  it('ends the quiet run at an explicit resolution and starts a new one afterwards', () => {
    const resolution: RequestConversationItem = {
      kind: 'wake',
      id: 'resolution',
      requestId: 'current',
      state: 'resolves',
      source: 'Screenshot agent finished',
      timestamp: '2026-11-06T12:03:00.000Z',
      summary: 'The split button is ready.',
      message: message('resolution', 'user', 'Finished.'),
      replyMessages: [message('answer', 'assistant', 'The split button is ready.')],
    };
    const result = project([
      status('before', 'current', 'Checking.'),
      resolution,
      status('after', 'current', 'Watching the restart.'),
    ]);

    expect(result.turns[0].rows.map((row) => row.kind)).toEqual([
      'background',
      'breakout',
      'background',
    ]);
    expect(result.turns[0].rows[1]).toMatchObject({ wake: resolution });
  });

  it('routes a late decision only to its origin request and exposes a jump target', () => {
    const decision: RequestConversationItem = {
      kind: 'wake',
      id: 'late-decision',
      requestId: 'older',
      state: 'needs-input',
      source: 'Export agent finished',
      timestamp: '2026-11-06T12:04:00.000Z',
      summary: 'Choose which edit to keep.',
      message: message('late-decision', 'user', 'An edit conflicts.'),
      replyMessages: [message('question', 'assistant', 'Keep yours, or let it overwrite?')],
      choices: [{ id: 'keep', label: 'Keep my edit' }],
    };
    const result = project(
      [status('current-status', 'current', 'Working.'), decision],
      [{ ...request('older', 'waiting-on-you'), unreadUpdates: 1 }, request('current')],
    );

    expect(result.turns[0].rows).toEqual([{ kind: 'breakout', id: decision.id, wake: decision }]);
    expect(result.turns[1].rows).toHaveLength(1);
    expect(result.turns[1].rows[0]).toMatchObject({ kind: 'background' });
    expect(result.jumpRequests.map((turn) => turn.id)).toEqual(['older']);
    expect(result.turns[0].unreadUpdates).toBe(1);
  });

  it('absorbs a mid-reply wake into that reply without splitting its answer', () => {
    const result = project([
      {
        kind: 'reply',
        id: 'reply',
        requestId: 'current',
        messages: [message('answer', 'assistant', 'One uninterrupted answer.')],
      },
      {
        ...status('mid-reply', 'current', 'The checker finished.'),
        state: 'absorbed',
        replyId: 'reply',
      },
    ]);

    expect(result.turns[0].rows).toHaveLength(1);
    expect(result.turns[0].rows[0]).toMatchObject({ kind: 'reply', id: 'reply' });
    expect(result.turns[0].workWakesByReply.get('reply')?.map((wake) => wake.id)).toEqual([
      'mid-reply',
    ]);
  });

  it('uses the supplied state even when the prose sounds important or routine', () => {
    const result = project([
      status('loud-prose', 'current', 'URGENT: everything failed and the request is done!'),
    ]);

    expect(result.turns[0].status).toBe('in-progress');
    expect(result.turns[0].rows[0]).toMatchObject({ kind: 'background' });
    expect(result.jumpRequests).toEqual([]);
  });

  it('never puts unknown-origin or unresolved absorbed wakes into the current request', () => {
    const unknown = status('unknown', 'unloaded-request', 'A late update.');
    const absorbed: RequestConversationItem = {
      ...status('missing-reply', 'current', 'A work update.'),
      state: 'absorbed',
      replyId: 'unloaded-reply',
    };
    const result = project([unknown, absorbed]);

    expect(result.turns[0].rows).toEqual([]);
    expect(result.unassignedItems.map((item) => item.id)).toEqual(['unknown', 'missing-reply']);
  });

  it('keeps only pending watches in the watching tray', () => {
    const result = project([], undefined, {
      watching: [
        {
          id: 'timer',
          requestId: 'current',
          kind: 'timer',
          label: 'App restart',
          state: 'pending',
        },
        { id: 'fired', requestId: 'current', kind: 'hook', label: 'Build', state: 'fired' },
      ],
    });

    expect(result.watching.map((watch) => watch.id)).toEqual(['timer']);
  });

  it('rejects automatic source messages as user-request anchors', () => {
    const automatic = message('hook', 'user', 'Hook fired.');
    automatic.metadata = { type: 'hook_wake', hookId: 'build' };
    const result = project(
      [status('wake', 'hook', 'The build is ready.')],
      [{ id: 'hook', prompt: automatic, status: 'done' }, request('current')],
    );

    expect(result.turns.map((turn) => turn.id)).toEqual(['current']);
    expect(result.unassignedItems.map((item) => item.id)).toEqual(['wake']);
  });
});
