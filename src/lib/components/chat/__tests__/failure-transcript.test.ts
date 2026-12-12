import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import { composeTranscript } from '../chat-scrollback-composition';
import {
  hideFailureEcho,
  isFailureEchoBlock,
  projectFailureTranscript,
} from '../failure-transcript';

const notice = (id: string, seq: number, appMessageId?: string): AgentMessage => ({
  id,
  seq,
  appMessageId,
  role: 'system',
  timestamp: '2026-10-07T06:00:00Z',
  contentBlocks: [{ type: 'text', text: `raw ${id}`, meta: { kind: 'turn-failure' } }],
});
const project = (history: AgentMessage[], tail: AgentMessage[], gap = false) =>
  projectFailureTranscript(composeTranscript(history, tail, gap), {
    agentId: 'agent',
    queue: [],
    foldEchoes: true,
  });

describe('failure transcript projection', () => {
  it('counts overlapping paginated rows once using canonical app identity', () => {
    const result = project(
      [notice('old', 1), notice('history-copy', 2, 'same')],
      [notice('tail-copy', 2, 'same'), notice('last', 3)],
    );
    expect(result.history).toHaveLength(1);
    expect(result.history[0].records.map((r) => r.messageId)).toEqual(['old', 'tail-copy', 'last']);
    expect(result.runsByAnchor.get('old')?.recordedFailureCount).toBe(3);
    expect([...result.collapsedMessageIds]).toEqual(['tail-copy', 'last']);
  });
  it('honors an explicit history gap even when resident sequence numbers look consecutive', () => {
    const result = project([notice('history', 1)], [notice('tail', 2)], true);
    expect(result.history.map((run) => run.anchorMessageId)).toEqual(['history', 'tail']);
    expect(result.collapsedMessageIds.size).toBe(0);
  });
  it('preserves partial work and new prompts between historical runs', () => {
    const partial: AgentMessage = {
      id: 'partial',
      seq: 2,
      role: 'assistant',
      timestamp: '2026-10-07T06:00:00Z',
      contentBlocks: [{ type: 'text', text: 'Partial work' }],
    };
    const result = project([notice('first', 1), partial], [notice('second', 3)]);
    expect(result.history.map((run) => run.anchorMessageId)).toEqual(['first', 'second']);
    expect(result.collapsedMessageIds.has('partial')).toBe(false);
  });
  it('folds failures whose reply only repeats the notice into one run and hides the copies', () => {
    const reason = 'Failed to refresh OAuth token: another process is refreshing it';
    const echo = (id: string, seq: number, text = reason): AgentMessage => ({
      id,
      seq,
      role: 'assistant',
      timestamp: '2026-10-07T06:00:00Z',
      contentBlocks: [{ type: 'text', text }],
    });
    const wrapped = (id: string, seq: number): AgentMessage => ({
      ...notice(id, seq),
      contentBlocks: [
        {
          type: 'text',
          text: `internal error: session/prompt failed: ${reason}: {"errorKind":"server_error"}`,
          meta: { kind: 'turn-failure' },
        },
      ],
    });
    const result = project(
      [echo('echo-1', 1), wrapped('fail-1', 2), echo('echo-2', 3), wrapped('fail-2', 4)],
      [],
    );
    expect(result.history.map((run) => run.records.map((r) => r.messageId))).toEqual([
      ['fail-1', 'fail-2'],
    ]);
    expect([...result.collapsedMessageIds].sort()).toEqual(['echo-1', 'echo-2', 'fail-2']);

    // A reply that says anything else stays, and still separates the runs.
    const distinct = project(
      [wrapped('fail-1', 1), echo('reply', 2, 'Checking the sandbox'), wrapped('fail-2', 3)],
      [],
    );
    expect(distinct.history.map((run) => run.anchorMessageId)).toEqual(['fail-1', 'fail-2']);
    expect(distinct.collapsedMessageIds.has('reply')).toBe(false);
  });

  it('hides only the repeated reply text of a failed turn that did real work', () => {
    const sentence = "You've hit your usage limit. Try again at 5:00 PM.";
    const turn: AgentMessage = {
      id: 'turn',
      seq: 1,
      role: 'assistant',
      timestamp: '2026-10-07T06:00:00Z',
      contentBlocks: [
        { type: 'tool_use', id: 'tool-1', name: 'shell', input: {} },
        { type: 'tool_result', tool_use_id: 'tool-1', content: sentence },
        { type: 'text', text: `${sentence}\n` },
      ],
    };
    const failed: AgentMessage = {
      ...notice('fail', 2),
      contentBlocks: [
        {
          type: 'text',
          text: `internal error: session/prompt failed: ${JSON.stringify({ message: sentence })}`,
          meta: { kind: 'turn-failure' },
        },
      ],
    };
    const result = project([turn, failed], []);
    expect(result.collapsedMessageIds.has('turn')).toBe(false);

    const shown = hideFailureEcho(turn.contentBlocks ?? [], result.echoTextByMessageId.get('turn'));
    expect(shown.map(isFailureEchoBlock)).toEqual([false, false, true]);
    // The message itself is untouched, and a message with no echo passes through.
    expect((turn.contentBlocks ?? []).some(isFailureEchoBlock)).toBe(false);
    expect(hideFailureEcho(turn.contentBlocks ?? [], result.echoTextByMessageId.get('fail'))).toBe(
      turn.contentBlocks,
    );
  });

  it('keeps a trailing error echo collapsed when pruning separates it from its failure notice', () => {
    const reason = 'Rate limit exceeded';
    const echo: AgentMessage = {
      id: 'echo-at-edge',
      seq: 10,
      role: 'assistant',
      timestamp: '2026-10-07T06:00:00Z',
      contentBlocks: [{ type: 'text', text: reason }],
    };
    const prunedNotice: AgentMessage = {
      ...notice('fail-pruned', 11),
      contentBlocks: [
        {
          type: 'text',
          text: `session failed: ${reason}`,
          meta: { kind: 'turn-failure' },
        },
      ],
    };
    const result = projectFailureTranscript(
      composeTranscript([echo], [notice('later-tail', 20)], true),
      {
        agentId: 'agent',
        queue: [],
        foldEchoes: true,
        trailingBoundaryMessage: prunedNotice,
      },
    );
    expect(result.collapsedMessageIds.has('echo-at-edge')).toBe(true);
  });
});
