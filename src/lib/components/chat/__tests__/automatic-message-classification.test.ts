import { describe, expect, it } from 'vitest';
import { extractAllContent, type AgentMessage, type QueuedMessage } from '$shared/types';
import {
  getAutomaticMessageKind,
  isAutomaticMessage,
  isAutomaticQueuedMessage,
  isEventWakeMessage,
  hasAutomaticMessageFailure,
} from '../event-wake-summary';

function message(metadata?: AgentMessage['metadata'], text = 'Full event details'): AgentMessage {
  return {
    id: 'input',
    role: 'user',
    contentBlocks: [{ type: 'text', text }],
    timestamp: '2026-10-22T15:00:00Z',
    metadata,
  };
}

describe('automatic input classification', () => {
  it.each([
    ['event_notification', 'workspace'],
    ['agent_message', 'agent'],
    ['chief_message', 'chief'],
    ['lineage_message', 'lineage'],
    ['hook_wake', 'hook'],
    ['pr_monitor_wake', 'pr'],
    ['script_monitor_wake', 'script'],
    ['workspace_archive_wake', 'archive'],
  ] as const)('recognizes %s even with incomplete source details', (type, kind) => {
    const input = message({ type });
    expect(getAutomaticMessageKind(input)).toBe(kind);
    expect(isAutomaticMessage(input)).toBe(true);
    expect(extractAllContent(input)).toBe('Full event details');
  });

  it('recognizes restored text-block metadata without changing workspace-banner routing', () => {
    const input = message();
    input.contentBlocks = [
      { type: 'text', text: 'Child reported', messageMetadata: { type: 'event_notification' } },
    ];
    expect(isEventWakeMessage(input)).toBe(true);
    expect(getAutomaticMessageKind(input)).toBe('workspace');
    expect(isEventWakeMessage(message({ type: 'hook_wake' }))).toBe(false);
  });

  it.each([
    ['[WORKSPACE EVENTS]\n1. [file:changed] updated', 'workspace'],
    ['[Background hook "Build"] finished', 'hook'],
    ['[PR monitor intent-hq/intent#42] checks failed', 'pr'],
  ])('keeps exact legacy framing distinguishable: %s', (text, kind) => {
    expect(getAutomaticMessageKind(message(undefined, text))).toBe(kind);
  });

  it('does not classify assistant prose, ordinary human messages, or unknown metadata', () => {
    expect(
      isAutomaticMessage({ ...message({ type: 'event_notification' }), role: 'assistant' }),
    ).toBe(false);
    expect(isAutomaticMessage(message(undefined, 'The PR hook reported a CI failure'))).toBe(false);
    expect(getAutomaticMessageKind(message({ type: 'future_metadata' }))).toBe('system');
    expect(isAutomaticMessage(undefined)).toBe(false);
    expect(
      isAutomaticMessage(
        message({ fromPrincipalId: 'human' }, '[WORKSPACE EVENTS] quoted by a person'),
      ),
    ).toBe(false);
  });

  it('honors human stamps before automatic tags and nested source metadata', () => {
    expect(isAutomaticMessage(message({ type: 'hook_wake', fromPrincipalId: 'human' }))).toBe(
      false,
    );
    const answers = message({ type: 'question_answers', source: 'system' });
    answers.contentBlocks = [
      { type: 'text', text: '[WORKSPACE EVENTS]', messageMetadata: { type: 'hook_wake' } },
    ];
    expect(isAutomaticMessage(answers)).toBe(false);
    expect(isEventWakeMessage(answers)).toBe(false);
  });

  it.each([{ source: 'system' }, { fromAgentId: 'agent-sender' }, { type: 'future_wake' }])(
    'recognizes opaque automatic source metadata %j',
    (metadata) => {
      expect(getAutomaticMessageKind(message(metadata))).toBe('system');
      expect(
        isAutomaticQueuedMessage({
          id: 'opaque',
          queuedAt: '',
          position: 0,
          content: 'Details',
          messageMetadata: metadata,
        }),
      ).toBe(true);
    },
  );

  it('uses source metadata before a conflicting legacy prefix', () => {
    expect(
      getAutomaticMessageKind(message({ type: 'script_monitor_wake' }, '[WORKSPACE EVENTS] logs')),
    ).toBe('script');
  });

  it('classifies queued sources without treating hold or failure markers as automatic', () => {
    const queued: QueuedMessage = {
      id: 'queued',
      content: 'Complete failure details',
      queuedAt: '2026-10-22T15:00:00Z',
      position: 3,
      holdKind: 'manual',
      requeuedAfterFailure: true,
    };
    expect(isAutomaticQueuedMessage(queued)).toBe(false);
    expect(isAutomaticQueuedMessage({ ...queued, messageMetadata: { type: 'hook_wake' } })).toBe(
      true,
    );
    expect(queued.content).toBe('Complete failure details');
    expect(queued.position).toBe(3);
    expect(queued.requeuedAfterFailure).toBe(true);
  });

  it('keeps combined retries containing human input in the human queue', () => {
    expect(
      isAutomaticQueuedMessage({
        id: 'combined',
        content: '[WORKSPACE EVENTS] plus human input',
        queuedAt: '',
        position: 0,
        messageMetadata: { type: 'event_notification' },
        recoverySources: [{ messageId: 'human', author: null, origin: 'user' }],
      }),
    ).toBe(false);
  });
});

describe('structured automatic input failures', () => {
  it.each(['agent:failed', 'hook:evicted', 'script:bailed', 'build:timeout'])(
    'recognizes namespaced failure event %s without redundant failure fields',
    (type) => {
      expect(
        hasAutomaticMessageFailure(
          message({
            type: 'event_notification',
            events: [{ type, data: { agentId: 'child' } }],
          }),
        ),
      ).toBe(true);
    },
  );

  it('recognizes numeric nonzero exit codes in script metadata and event data', () => {
    expect(hasAutomaticMessageFailure(message({ type: 'script_monitor_wake', exitCode: 1 }))).toBe(
      true,
    );
    expect(hasAutomaticMessageFailure(message({ type: 'script_monitor_wake', exitCode: -1 }))).toBe(
      true,
    );
    expect(
      hasAutomaticMessageFailure(
        message({
          type: 'event_notification',
          events: [{ type: 'script:finished', data: { exitCode: 2 } }],
        }),
      ),
    ).toBe(true);
    for (const exitCode of [0, null, '1', Number.NaN]) {
      expect(hasAutomaticMessageFailure(message({ type: 'script_monitor_wake', exitCode }))).toBe(
        false,
      );
    }
    expect(
      hasAutomaticMessageFailure(
        message({
          type: 'event_notification',
          events: [{ type: 'agent:completed', data: { name: 'failed' } }],
        }),
      ),
    ).toBe(false);
  });

  it.each([
    'failed',
    'bailed',
    'evicted',
    'cancelled',
    'expired',
    'timeout',
    'timed_out',
    'failed_checks',
  ])('recognizes structured status/reason %s', (state) => {
    expect(hasAutomaticMessageFailure(message({ type: 'hook_wake', reason: state }))).toBe(true);
    expect(
      hasAutomaticMessageFailure(message({ type: 'script_monitor_wake', status: state })),
    ).toBe(true);
    expect(
      hasAutomaticMessageFailure(
        message({ type: 'event_notification', events: [{ data: { status: state } }] }),
      ),
    ).toBe(true);
    expect(
      hasAutomaticMessageFailure(
        message({ type: 'event_notification', events: [{ data: { reason: state } }] }),
      ),
    ).toBe(true);
  });

  it.each(['Runtime failed', { message: 'Runtime failed' }, true])(
    'recognizes explicit structured errors %j',
    (error) => {
      expect(hasAutomaticMessageFailure(message({ type: 'future_wake', error }))).toBe(true);
      expect(
        hasAutomaticMessageFailure(
          message({ type: 'event_notification', events: [{ data: { error } }] }),
        ),
      ).toBe(true);
    },
  );

  it('reads restored block metadata and does not scan prose or human messages', () => {
    const restored = message();
    restored.contentBlocks = [
      {
        type: 'text',
        text: 'Full details',
        messageMetadata: { type: 'hook_wake', reason: 'expired' },
      },
    ];
    expect(hasAutomaticMessageFailure(restored)).toBe(true);
    expect(
      hasAutomaticMessageFailure(
        message(
          { type: 'hook_wake', reason: 'dispatched', error: '' },
          'The prior CI run failed and timed out',
        ),
      ),
    ).toBe(false);
    expect(
      hasAutomaticMessageFailure(
        message({ fromPrincipalId: 'human', type: 'hook_wake', status: 'failed' }),
      ),
    ).toBe(false);
    expect(
      hasAutomaticMessageFailure(
        message({
          type: 'event_notification',
          events: [null, { data: { status: 'completed', error: false } }],
        }),
      ),
    ).toBe(false);
    expect(hasAutomaticMessageFailure(undefined)).toBe(false);
  });
});
