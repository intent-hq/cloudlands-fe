import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import {
  computeMessageContentHash,
  deduplicateAgentMessages,
  hasNearDuplicateAssistantContent,
  insertAgentMessageWithDedup,
  mergeAgentSessionMessagesWithPolicy,
  normalizeAgentMessage,
  replaceAgentMessageByIdWithDedup,
} from '../message-dedup';

function makeAssistant(
  id: string,
  text: string,
  overrides: Partial<AgentMessage> = {},
): AgentMessage {
  return {
    id,
    role: 'assistant',
    timestamp: '2024-01-01T00:00:00.000Z',
    contentBlocks: [{ type: 'text', text }],
    ...overrides,
  };
}

describe('message-dedup utility', () => {
  it('removes exact duplicate ids', () => {
    const message = makeAssistant('msg_same', 'hello');
    expect(deduplicateAgentMessages([message, message])).toEqual([message]);
  });

  it('merges app-owned ids and keeps canonical backend identity', () => {
    const local = makeAssistant('local-id', 'draft', { appMessageId: 'app_msg_1' });
    const backend = makeAssistant('msg_backend', 'final', {
      appMessageId: 'app_msg_1',
      metadata: { model: 'test' },
    });

    expect(deduplicateAgentMessages([local, backend])).toMatchObject([
      { id: 'msg_backend', appMessageId: 'app_msg_1', metadata: { model: 'test' } },
    ]);
  });

  it("does not carry a settled local row's provisional marker onto the canonical row it merges into", () => {
    const local = makeAssistant('local-id', 'final', {
      appMessageId: 'app_msg_prov',
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const backend = makeAssistant('msg_backend', 'final', { appMessageId: 'app_msg_prov' });

    const [merged] = deduplicateAgentMessages([local, backend]);
    expect(merged.id).toBe('msg_backend');
    expect(merged).not.toHaveProperty('provisional');
  });

  it('drops the provisional marker when a canonical row merges into a provisional row that keeps identity', () => {
    const settledLocally = makeAssistant('msg_firehose', 'final', {
      turnNumber: 3,
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const canonical = makeAssistant('msg_transcript', 'final', { turnNumber: 3 });

    const [merged] = deduplicateAgentMessages([settledLocally, canonical]);
    expect(merged.id).toBe('msg_firehose');
    expect(merged).not.toHaveProperty('provisional');
  });

  it('keeps the provisional marker when a settled provisional row merges with a streaming row', () => {
    const streaming = makeAssistant('msg_stream', 'final', { turnNumber: 3, isStreaming: true });
    const settledLocally = makeAssistant('msg_settled', 'final', {
      turnNumber: 3,
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });

    const [merged] = deduplicateAgentMessages([streaming, settledLocally]);
    expect(merged.id).toBe('msg_settled');
    expect(merged.provisional).toBe(true);
  });

  it('keeps the provisional marker when the losing row is still live via streamingComplete:false', () => {
    const settledLocally = makeAssistant('msg_local', 'final', {
      appMessageId: 'app_msg_live',
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const liveAlias = makeAssistant('live-alias', 'final', {
      appMessageId: 'app_msg_live',
      streamingComplete: false,
    });

    const [merged] = deduplicateAgentMessages([settledLocally, liveAlias]);
    expect(merged.id).toBe('msg_local');
    expect(merged.provisional).toBe(true);
  });

  it('keeps the provisional marker when a near-duplicate merge retains the provisional row content', () => {
    const partial = 'a'.repeat(220);
    const settledLocally = makeAssistant('msg_firehose', partial, {
      turnNumber: 3,
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const canonical = makeAssistant('msg_transcript', `${partial} the end.`, { turnNumber: 3 });

    const [merged] = deduplicateAgentMessages([settledLocally, canonical]);
    expect(merged.id).toBe('msg_firehose');
    expect(computeMessageContentHash(merged)).not.toBe(computeMessageContentHash(canonical));
    expect(merged.provisional).toBe(true);
  });

  it('keeps the provisional marker when fingerprints match but the retained blocks differ', () => {
    const toolResult = (isError: boolean) => ({
      type: 'tool_result' as const,
      id: 'tool-result-1',
      tool_use_id: 'call-1',
      output: 'done',
      is_error: isError,
    });
    const settledLocally = makeAssistant('msg_firehose', '', {
      turnNumber: 3,
      contentBlocks: [toolResult(false)],
      isStreaming: false,
      streamingComplete: true,
      provisional: true,
    });
    const canonical = makeAssistant('msg_transcript', '', {
      turnNumber: 3,
      contentBlocks: [toolResult(true)],
    });

    const [merged] = deduplicateAgentMessages([settledLocally, canonical]);
    expect(merged.id).toBe('msg_firehose');
    expect(computeMessageContentHash(merged)).toBe(computeMessageContentHash(canonical));
    expect(merged.contentBlocks).toEqual([toolResult(false)]);
    expect(merged.provisional).toBe(true);
  });

  it('merges an optimistic user message into the canonical one without duplicating', () => {
    const optimistic: AgentMessage = {
      id: 'optimistic_abc',
      role: 'user',
      appMessageId: 'app_msg_user_1',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hello there' }],
    };
    const canonical: AgentMessage = {
      id: '550e8400-e29b-41d4-a716-446655440010',
      role: 'user',
      appMessageId: 'app_msg_user_1',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [
        { type: 'text', text: 'Hello there' },
        { type: 'image', data: 'base64data', mimeType: 'image/png' },
      ],
      metadata: { contextReferences: [{ type: 'file', identifier: 'src/foo.ts' }] },
    };

    const merged = insertAgentMessageWithDedup([optimistic], canonical);
    expect(merged).toHaveLength(1);
    // Canonical contentBlocks (with attachments) and metadata win the merge
    expect(merged[0]).toMatchObject({
      role: 'user',
      appMessageId: 'app_msg_user_1',
      contentBlocks: canonical.contentBlocks,
      metadata: canonical.metadata,
    });
  });

  it('merges a daemon user echo lacking appMessageId into the optimistic message (older-daemon fallback)', () => {
    const optimistic: AgentMessage = {
      id: '550e8400-e29b-41d4-a716-446655440020',
      role: 'user',
      appMessageId: 'app_msg_user_fallback',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Ship it' }],
    };
    const canonicalEcho: AgentMessage = {
      id: 'msg_user_echo',
      role: 'user',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'Ship it' }],
    };

    const inserted = insertAgentMessageWithDedup([optimistic], canonicalEcho);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      id: 'msg_user_echo',
      appMessageId: 'app_msg_user_fallback',
      role: 'user',
    });

    const deduped = deduplicateAgentMessages([optimistic, canonicalEcho]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toMatchObject({
      id: 'msg_user_echo',
      appMessageId: 'app_msg_user_fallback',
      role: 'user',
    });
  });

  it('merges a user-msg-prefixed daemon echo lacking appMessageId into the optimistic message (§7.1 delta path)', () => {
    // P0 regression (post-#559): the §7.1 chat.subscribe user-row delta
    // carries no appMessageId, and the daemon mints user rows as
    // `user-msg-{uuid}` (PROTOCOL §5.5) — not `msg_…`. The content fallback
    // must recognize that id shape as daemon-canonical, or every normal send
    // duplicates in the live transcript.
    const optimistic: AgentMessage = {
      id: '550e8400-e29b-41d4-a716-446655440030',
      role: 'user',
      appMessageId: 'app_msg_user_delta',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Q: Deploy now?\nA: Yes' }],
    };
    const canonicalEcho: AgentMessage = {
      id: 'user-msg-7c1f4e0a-1111-2222-3333-444455556666',
      role: 'user',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [
        {
          type: 'text',
          id: 'user-msg-7c1f4e0a-1111-2222-3333-444455556666:0',
          text: 'Q: Deploy now?\nA: Yes',
        },
      ],
    };

    const deduped = deduplicateAgentMessages([optimistic, canonicalEcho]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toMatchObject({
      id: 'user-msg-7c1f4e0a-1111-2222-3333-444455556666',
      appMessageId: 'app_msg_user_delta',
      role: 'user',
    });

    const inserted = insertAgentMessageWithDedup([optimistic], canonicalEcho);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({
      id: 'user-msg-7c1f4e0a-1111-2222-3333-444455556666',
      appMessageId: 'app_msg_user_delta',
      role: 'user',
    });
  });

  it('prefers the id-based match over a same-content sibling when the echo carries appMessageId', () => {
    const contentTwin: AgentMessage = {
      id: 'msg_older_same_content',
      role: 'user',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Same words' }],
    };
    const optimistic: AgentMessage = {
      id: '550e8400-e29b-41d4-a716-446655440021',
      role: 'user',
      appMessageId: 'app_msg_user_target',
      timestamp: '2024-01-01T00:00:00.500Z',
      contentBlocks: [{ type: 'text', text: 'Same words' }],
    };
    const canonicalEcho: AgentMessage = {
      id: 'msg_user_echo_2',
      role: 'user',
      appMessageId: 'app_msg_user_target',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'Same words' }],
    };

    const merged = insertAgentMessageWithDedup([contentTwin, optimistic], canonicalEcho);
    expect(merged).toHaveLength(2);
    expect(merged.map((m) => m.id)).toContain('msg_older_same_content');
    expect(merged).toContainEqual(
      expect.objectContaining({ id: 'msg_user_echo_2', appMessageId: 'app_msg_user_target' }),
    );
  });

  it('keeps same-content user messages with different appMessageIds distinct', () => {
    const firstSend: AgentMessage = {
      id: '550e8400-e29b-41d4-a716-446655440022',
      role: 'user',
      appMessageId: 'app_msg_send_1',
      timestamp: '2024-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Yes' }],
    };
    const secondSend: AgentMessage = {
      id: 'msg_second_send',
      role: 'user',
      appMessageId: 'app_msg_send_2',
      timestamp: '2024-01-01T00:00:01.000Z',
      contentBlocks: [{ type: 'text', text: 'Yes' }],
    };

    expect(deduplicateAgentMessages([firstSend, secondSend])).toHaveLength(2);
    expect(insertAgentMessageWithDedup([firstSend], secondSend)).toHaveLength(2);
  });

  it('collapses the observed same-appMessageId assistant duplicate shape', () => {
    const appMessageId = 'app_msg_observed';
    const streaming = makeAssistant(
      '550e8400-e29b-41d4-a716-446655440001',
      'I inspected the file.',
      {
        appMessageId,
        isStreaming: true,
        contentBlocks: [
          { type: 'text', text: 'I inspected the file.' },
          { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'src/foo.ts' } },
        ],
      },
    );
    const backendFinal = makeAssistant('msg_backend_observed', 'I inspected the file.', {
      appMessageId,
      isStreaming: false,
      timestamp: '2024-01-01T00:00:02.000Z',
      contentBlocks: [
        { type: 'text', text: 'I inspected the file.' },
        { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { path: 'src/foo.ts' } },
        { type: 'tool_result', tool_use_id: 'toolu_1', output: { content: 'file contents' } },
      ],
    });

    const deduped = deduplicateAgentMessages([streaming, backendFinal]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]).toMatchObject({
      id: 'msg_backend_observed',
      appMessageId,
      isStreaming: false,
    });
  });

  it('collapses a streaming placeholder into its finalized assistant message', () => {
    const streaming = makeAssistant('msg_stream', 'same final text', {
      appMessageId: 'app_msg_stream',
      isStreaming: true,
    });
    const final = makeAssistant('msg_final', 'same final text', {
      appMessageId: 'app_msg_final',
      isStreaming: false,
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(deduplicateAgentMessages([streaming, final])).toMatchObject([
      { id: 'msg_final', appMessageId: 'app_msg_final', isStreaming: false },
    ]);
  });

  it('preserves close-timestamp same-content assistant replies with different appMessageIds when turnNumber is missing', () => {
    const first = makeAssistant('msg_first_reply', 'Repeated answer', {
      appMessageId: 'app_msg_first_reply',
    });
    const second = makeAssistant('msg_second_reply', 'Repeated answer', {
      appMessageId: 'app_msg_second_reply',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(deduplicateAgentMessages([first, second])).toEqual([first, second]);
  });

  it('preserves close-timestamp same-content final assistant replies when exactly one has appMessageId and turnNumber is missing', () => {
    const first = makeAssistant('msg_first_reply', 'Repeated answer');
    const second = makeAssistant('msg_second_reply', 'Repeated answer', {
      appMessageId: 'app_msg_second_reply',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(deduplicateAgentMessages([first, second])).toEqual([first, second]);
  });

  it('collapses exactly-one-appMessageId final assistant replies when explicit turnNumber matches', () => {
    const first = makeAssistant('msg_first_reply', 'Repeated answer', { turnNumber: 7 });
    const second = makeAssistant('msg_second_reply', 'Repeated answer', {
      appMessageId: 'app_msg_second_reply',
      timestamp: '2024-01-01T00:00:02.000Z',
      turnNumber: 7,
    });

    expect(deduplicateAgentMessages([first, second])).toMatchObject([
      { id: 'msg_second_reply', appMessageId: 'app_msg_second_reply', turnNumber: 7 },
    ]);
  });

  it('preserves close-timestamp same-content canonical assistant replies when turnNumber is missing', () => {
    const first = makeAssistant('msg_first_reply', 'Repeated answer');
    const second = makeAssistant('msg_second_reply', 'Repeated answer', {
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(deduplicateAgentMessages([first, second])).toEqual([first, second]);
  });

  it('preserves near-duplicate assistant replies with different appMessageIds when turnNumber is missing', () => {
    const prefix = 'Shared assistant answer. '.repeat(20);
    const first = makeAssistant('msg_first_reply', `${prefix}first distinct ending`, {
      appMessageId: 'app_msg_first_reply',
    });
    const second = makeAssistant('msg_second_reply', `${prefix}second distinct ending`, {
      appMessageId: 'app_msg_second_reply',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(hasNearDuplicateAssistantContent(first, second)).toBe(false);
    expect(deduplicateAgentMessages([first, second])).toEqual([first, second]);
  });

  it('preserves near-duplicate final-final restore/backend messages with one appMessageId and missing turnNumber', () => {
    const prefix = 'Shared assistant reasoning. '.repeat(20);
    const restored = makeAssistant('msg_restored', `${prefix}temporary restored ending`);
    const backendFinal = makeAssistant('msg_backend_final', `${prefix}backend final ending`, {
      appMessageId: 'app_msg_backend_final',
      timestamp: '2024-01-01T00:00:04.000Z',
      metadata: { stopReason: 'end_turn' },
    });

    expect(hasNearDuplicateAssistantContent(restored, backendFinal)).toBe(false);
    expect(deduplicateAgentMessages([restored, backendFinal])).toEqual([restored, backendFinal]);
  });

  it('uses the same exactly-one-appMessageId near-duplicate policy for incremental insertion', () => {
    const prefix = 'Long common assistant answer. '.repeat(18);
    const existing = makeAssistant('msg_restored', `${prefix}renderer ending`);
    const incoming = makeAssistant('msg_backend_final', `${prefix}backend ending`, {
      appMessageId: 'app_msg_backend_final',
      timestamp: '2024-01-01T00:00:03.000Z',
    });

    expect(insertAgentMessageWithDedup([existing], incoming)).toEqual([existing, incoming]);
  });

  it('preserves near text across explicit different turns', () => {
    const prefix = 'Repeated answer body. '.repeat(20);
    const firstTurn = makeAssistant('msg_first', `${prefix}first`, { turnNumber: 1 });
    const secondTurn = makeAssistant('msg_second', `${prefix}second`, {
      appMessageId: 'app_msg_second',
      timestamp: '2024-01-01T00:00:03.000Z',
      turnNumber: 2,
    });

    expect(deduplicateAgentMessages([firstTurn, secondTurn])).toHaveLength(2);
  });

  it('preserves genuinely different assistant answers with early divergence', () => {
    const first = makeAssistant('msg_first', `First answer. ${'A'.repeat(250)}`);
    const second = makeAssistant('msg_second', `Second answer. ${'A'.repeat(250)}`, {
      appMessageId: 'app_msg_second',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(hasNearDuplicateAssistantContent(first, second)).toBe(false);
    expect(deduplicateAgentMessages([first, second])).toHaveLength(2);
  });

  it('keeps distinct tool_result content hashes when only legacy tool ids differ', () => {
    const first = makeAssistant('msg_first', '', {
      contentBlocks: [{ type: 'tool_result', toolCallId: 'tool-1', output: 'ok' }],
    });
    const second = makeAssistant('msg_second', '', {
      contentBlocks: [{ type: 'tool_result', toolCallId: 'tool-2', output: 'ok' }],
    });

    expect(computeMessageContentHash(first)).not.toBe(computeMessageContentHash(second));
  });

  it('deduplicates after replacing a local message with an existing canonical id', () => {
    const local = makeAssistant('local-id', 'same text');
    const canonical = makeAssistant('msg_backend', 'same text');
    const replacement = makeAssistant('msg_backend', 'same text', {
      metadata: { stopReason: 'end_turn' },
    });

    expect(
      replaceAgentMessageByIdWithDedup([local, canonical], 'local-id', replacement),
    ).toMatchObject([{ id: 'msg_backend', metadata: { stopReason: 'end_turn' } }]);
  });

  it('preserves late-diverging answers when the differing suffix exceeds ten percent', () => {
    const prefix = 'A'.repeat(180);
    const first = makeAssistant('msg_first', `${prefix}${'B'.repeat(60)}`);
    const second = makeAssistant('msg_second', `${prefix}${'C'.repeat(60)}`, {
      appMessageId: 'app_msg_second',
      timestamp: '2024-01-01T00:00:02.000Z',
    });

    expect(hasNearDuplicateAssistantContent(first, second)).toBe(false);
    expect(deduplicateAgentMessages([first, second])).toHaveLength(2);
  });

  it('rejects stale shorter session snapshots outside stream reducers', () => {
    const currentMessages = [
      makeAssistant('msg_user', 'prompt', { role: 'user' }),
      makeAssistant('msg_reply', 'complete'),
    ];

    const result = mergeAgentSessionMessagesWithPolicy({
      currentMessages,
      incomingMessages: [currentMessages[0]],
      currentIsStreaming: false,
      nextIsStreaming: false,
    });

    expect(result).toMatchObject({ accepted: false, reason: 'stale-fewer-messages' });
    expect(result.messages).toBe(currentMessages);
  });

  it('rejects same-length lower-content snapshots outside stream reducers', () => {
    const current = makeAssistant('msg_reply', 'complete assistant content');
    const stale = makeAssistant('msg_reply', 'short');

    const result = mergeAgentSessionMessagesWithPolicy({
      currentMessages: [current],
      incomingMessages: [stale],
      currentIsStreaming: false,
      nextIsStreaming: false,
    });

    expect(result).toMatchObject({ accepted: false, reason: 'stale-less-content' });
  });

  it('rejects active streaming content-block count regressions outside stream reducers', () => {
    const current = makeAssistant('msg_reply', 'Before', {
      isStreaming: true,
      contentBlocks: [
        { type: 'text', text: 'Before' },
        { type: 'tool_use', id: 'tool-1', name: 'search' },
      ],
    });
    const stale = makeAssistant('msg_reply', 'Before', {
      isStreaming: true,
      contentBlocks: [{ type: 'text', text: 'Before' }],
    });

    const result = mergeAgentSessionMessagesWithPolicy({
      currentMessages: [current],
      incomingMessages: [stale],
      currentIsStreaming: true,
      nextIsStreaming: true,
    });

    expect(result).toMatchObject({ accepted: false, reason: 'streaming-fewer-content-blocks' });
  });
});

// Captured from authenticated history after a queue drain followed by a direct
// send: equal text 176ms apart, separate submission identities, one app ID.
const rapidAuthoritativeMessages: AgentMessage[] = [
  {
    id: 'user-msg-8cfd9022-80bf-4c00-9d37-7b72cefc3cce',
    role: 'user',
    contentBlocks: [
      {
        type: 'text',
        text: 'Rapid identical',
        messageMetadata: {
          queueInfo: {
            queuedMessageId: 'a788872d-865e-40d6-8552-6d1a4d6c440f',
          },
        },
        id: 'user-msg-8cfd9022-80bf-4c00-9d37-7b72cefc3cce:0',
      },
    ],
    metadata: {
      fromPrincipalId: '8c621e89-4327-431d-b16e-81ffc7c3f7c7',
      submissionIds: ['a788872d-865e-40d6-8552-6d1a4d6c440f'],
      queueInfo: {
        queuedMessageId: 'a788872d-865e-40d6-8552-6d1a4d6c440f',
      },
    },
    author: {
      principalId: '8c621e89-4327-431d-b16e-81ffc7c3f7c7',
      login: null,
      displayName: null,
      avatarUrl: null,
    },
    timestamp: '2026-10-03T13:59:18.905612589Z',
  },
  {
    id: '5c8c3576-fa3b-4b97-a9f4-56e09072af14',
    role: 'user',
    contentBlocks: [
      {
        type: 'text',
        text: 'Rapid identical',
        id: '5c8c3576-fa3b-4b97-a9f4-56e09072af14:0',
      },
    ],
    metadata: {
      userAppMessageId: 'app_msg_a073ad5b-ebec-4586-a876-c198e6c4d216',
      fromPrincipalId: '8c621e89-4327-431d-b16e-81ffc7c3f7c7',
      submissionIds: ['5c8c3576-fa3b-4b97-a9f4-56e09072af14'],
    },
    appMessageId: 'app_msg_a073ad5b-ebec-4586-a876-c198e6c4d216',
    author: {
      principalId: '8c621e89-4327-431d-b16e-81ffc7c3f7c7',
      login: null,
      displayName: null,
      avatarUrl: null,
    },
    timestamp: '2026-10-03T13:59:19.081686875Z',
  },
];

describe('authoritative rapid submission identities', () => {
  it.each([false, true])(
    'retains both history rows regardless of arrival order (reverse=%s)',
    (reverse) => {
      const rows = reverse ? [...rapidAuthoritativeMessages].reverse() : rapidAuthoritativeMessages;
      expect(deduplicateAgentMessages(rows).map((row) => row.id)).toEqual(
        rows.map((row) => row.id),
      );
      expect(insertAgentMessageWithDedup([rows[0]], rows[1]).map((row) => row.id)).toEqual(
        rows.map((row) => row.id),
      );
    },
  );

  it('retains both rows when replacing an earlier projection with authoritative history', () => {
    const [queued, direct] = rapidAuthoritativeMessages;
    expect(
      replaceAgentMessageByIdWithDedup(
        [queued, { ...direct, id: 'pending-direct' }],
        'pending-direct',
        direct,
      ).map((row) => row.id),
    ).toEqual([queued.id, direct.id]);
  });

  it('still collapses repeated deliveries of the same authoritative row', () => {
    const [queued, direct] = rapidAuthoritativeMessages;
    expect(deduplicateAgentMessages([queued, queued, direct, direct]).map((row) => row.id)).toEqual(
      [queued.id, direct.id],
    );
    expect(insertAgentMessageWithDedup([queued], queued)).toEqual([queued]);
  });

  it('still merges the matching app identity without consuming an identical sibling', () => {
    const [queued, direct] = rapidAuthoritativeMessages;
    const optimistic = { ...direct, id: 'optimistic-direct', metadata: undefined };
    const rows = insertAgentMessageWithDedup([queued, optimistic], direct);
    expect(rows.map((row) => row.id)).toEqual([queued.id, direct.id]);
  });
});

// Recovery leaves replace flat aliases on a persisted combined retry row.
const recoveredAuthoritative: AgentMessage = {
  ...rapidAuthoritativeMessages[0],
  metadata: {
    recoverySources: [
      {
        messageId: 'source-a',
        submissionIds: ['source-a'],
        author: { principalId: 'alice', login: null, displayName: null, avatarUrl: null },
        origin: 'user',
      },
      {
        messageId: 'source-b',
        submissionIds: ['source-b'],
        author: { principalId: 'bob', login: null, displayName: null, avatarUrl: null },
        origin: 'user',
      },
    ],
  },
};
describe('authoritative recovery-source identities', () => {
  it.each([false, true])(
    'preserves recovery and distinct direct rows in bulk, insert and replacement (reverse=%s)',
    (reverse) => {
      const direct = rapidAuthoritativeMessages[1];
      const rows = reverse ? [direct, recoveredAuthoritative] : [recoveredAuthoritative, direct];
      const ids = rows.map((message) => message.id);
      expect.soft(deduplicateAgentMessages(rows).map((message) => message.id)).toEqual(ids);
      expect
        .soft(insertAgentMessageWithDedup([rows[0]], rows[1]).map((message) => message.id))
        .toEqual(ids);
      expect
        .soft(
          replaceAgentMessageByIdWithDedup(
            [rows[0], { ...rows[1], id: 'pending' }],
            'pending',
            rows[1],
          ).map((message) => message.id),
        )
        .toEqual(ids);
    },
  );
  it('deduplicates same recovery row and matching app echoes without consuming its sibling', () => {
    const recovered = { ...recoveredAuthoritative, appMessageId: 'app_msg_recovery' };
    const direct = rapidAuthoritativeMessages[1];
    expect(
      deduplicateAgentMessages([recovered, recovered, direct]).map((message) => message.id),
    ).toEqual([recovered.id, direct.id]);
    expect(insertAgentMessageWithDedup([recovered], recovered)).toEqual([recovered]);
    const optimistic = { ...recovered, id: 'optimistic-recovery', metadata: undefined };
    expect(
      insertAgentMessageWithDedup([optimistic, direct], recovered).map((message) => message.id),
    ).toEqual([recovered.id, direct.id]);
  });
  it('retains a recovery row whose legacy source has no submission aliases', () => {
    const recovered = {
      ...recoveredAuthoritative,
      metadata: {
        recoverySources: [{ messageId: 'legacy-source', author: null, origin: 'user' as const }],
      },
    };
    const direct = rapidAuthoritativeMessages[1];
    expect(deduplicateAgentMessages([recovered, direct]).map((message) => message.id)).toEqual([
      recovered.id,
      direct.id,
    ]);
  });
});

describe('normalizeAgentMessage identity preservation & dedup memoization', () => {
  it('returns already-normalized messages by reference without adding undefined legacy keys', () => {
    const modern = makeAssistant('msg_norm_1', 'hello');
    const result = normalizeAgentMessage(modern);
    expect(result).toBe(modern);
    expect('toolCalls' in result).toBe(false);
    expect('toolResults' in result).toBe(false);

    const withStringLegacy: AgentMessage = {
      ...modern,
      toolCalls: [
        {
          id: 'tc-1',
          name: 'read',
          arguments: {},
          timestamp: '2024-01-01T00:00:00.000Z',
        },
      ],
      toolResults: [
        {
          toolCallId: 'tc-1',
          content: 'ok',
          timestamp: '2024-01-01T00:00:01.000Z',
        },
      ],
    };
    expect(normalizeAgentMessage(withStringLegacy)).toBe(withStringLegacy);
  });

  it('allocates and normalizes only when Date instances are present', () => {
    const date = new Date('2024-01-01T00:00:00.000Z');
    const withDateTimestamp = makeAssistant('msg_date_1', 'hello', {
      timestamp: date as unknown as string,
    });
    const normalized = normalizeAgentMessage(withDateTimestamp);
    expect(normalized).not.toBe(withDateTimestamp);
    expect(normalized.timestamp).toBe('2024-01-01T00:00:00.000Z');
    expect('toolCalls' in normalized).toBe(false);

    const unchangedCall = {
      id: 'tc-unchanged',
      name: 'read',
      arguments: {},
      timestamp: '2024-01-01T00:00:00.000Z',
    };
    const dateCall = {
      id: 'tc-date',
      name: 'write',
      arguments: {},
      timestamp: date as unknown as string,
    };
    const withLegacyDate: AgentMessage = {
      ...makeAssistant('msg_date_2', 'hello'),
      toolCalls: [unchangedCall, dateCall],
    };
    const normalizedLegacy = normalizeAgentMessage(withLegacyDate);
    expect(normalizedLegacy).not.toBe(withLegacyDate);
    expect(normalizedLegacy.toolCalls?.[0]).toBe(unchangedCall);
    expect(normalizedLegacy.toolCalls?.[1]).not.toBe(dateCall);
    expect(normalizedLegacy.toolCalls?.[1].timestamp).toBe('2024-01-01T00:00:00.000Z');
  });

  it('memoizes computeMessageContentHash via WeakMap and avoids re-hashing unchanged messages across streaming ticks', () => {
    let toolInputReads = 0;
    const toolInput = {};
    Object.defineProperty(toolInput, 'path', {
      enumerable: true,
      get() {
        toolInputReads += 1;
        return '/src/app.ts';
      },
    });
    const settled = makeAssistant('msg_settled', '', {
      timestamp: '2024-01-01T00:00:10.000Z',
      contentBlocks: [
        { type: 'text', text: 'x'.repeat(240) },
        { type: 'tool_use', id: 'tu-1', name: 'read_file', input: toolInput },
      ],
    });
    const streamingTick1 = makeAssistant('msg_live', 'y'.repeat(240), {
      timestamp: '2024-01-01T00:00:15.000Z',
      isStreaming: true,
    });
    const streamingTick2 = makeAssistant('msg_live', `${'y'.repeat(240)} more`, {
      timestamp: '2024-01-01T00:00:15.000Z',
      isStreaming: true,
    });

    // Even when settled & streaming are within 30s (triggering the near-dup candidate check),
    // `settled` is hashed once and reused from WeakMap across ticks.
    expect(deduplicateAgentMessages([settled, streamingTick1])).toHaveLength(2);
    expect(deduplicateAgentMessages([settled, streamingTick2])).toHaveLength(2);
    expect(computeMessageContentHash(settled)).toBe(computeMessageContentHash(settled));
    expect(toolInputReads).toBe(1);
  });

  it('preserves near-duplicate assistant dedup parity for streaming/finalized and same-turn pairs', () => {
    const base = 'Detailed explanation '.repeat(15); // > 300 chars
    const streaming = makeAssistant('msg_stream_nd', base, {
      timestamp: '2024-01-01T00:00:00.000Z',
      isStreaming: true,
    });
    const finalized = makeAssistant('msg_final_nd', `${base} done.`, {
      timestamp: '2024-01-01T00:00:05.000Z',
      isStreaming: false,
    });

    // Both orderings collapse into the finalized row.
    const forward = deduplicateAgentMessages([streaming, finalized]);
    expect(forward).toHaveLength(1);
    expect(forward[0].id).toBe('msg_final_nd');
    expect(forward[0].isStreaming).toBe(false);

    const reversed = deduplicateAgentMessages([finalized, streaming]);
    expect(reversed).toHaveLength(1);
    expect(reversed[0].id).toBe('msg_final_nd');
    expect(reversed[0].isStreaming).toBe(false);

    // Same explicit turnNumber collapses finalized near-duplicates.
    const turnA = makeAssistant('msg_turn_a', base, {
      timestamp: '2024-01-01T00:00:00.000Z',
      turnNumber: 7,
    });
    const turnB = makeAssistant('msg_turn_b', `${base} extra.`, {
      timestamp: '2024-01-01T00:00:04.000Z',
      turnNumber: 7,
    });
    expect(deduplicateAgentMessages([turnA, turnB])).toHaveLength(1);

    // Explicit different turnNumber never collapses.
    const diffTurn = makeAssistant('msg_turn_other', `${base} extra.`, {
      timestamp: '2024-01-01T00:00:04.000Z',
      turnNumber: 8,
    });
    expect(deduplicateAgentMessages([turnA, diffTurn])).toHaveLength(2);
  });

  it('re-indexes surviving prevIdx when a streaming merge copies turnNumber onto a turn-less finalized row', () => {
    const base = 'Detailed explanation '.repeat(15); // > 300 chars
    const finalizedNoTurn = makeAssistant('msg_final_no_turn', base, {
      timestamp: '2024-01-01T00:00:00.000Z',
      isStreaming: false,
    });
    const streamingTurn7 = makeAssistant('msg_stream_t7', `${base} part`, {
      timestamp: '2024-01-01T00:00:02.000Z',
      isStreaming: true,
      turnNumber: 7,
    });
    const finalizedTurn7 = makeAssistant('msg_final_t7', `${base} part!`, {
      timestamp: '2024-01-01T00:00:04.000Z',
      isStreaming: false,
      turnNumber: 7,
    });

    const deduped = deduplicateAgentMessages([finalizedNoTurn, streamingTurn7, finalizedTurn7]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].id).toBe('msg_final_no_turn');
    expect(deduped[0].turnNumber).toBe(7);
  });

  it('inserts re-indexed prevIdx in ascending sorted order when the turn bucket already holds a higher index', () => {
    const base = 'Detailed explanation '.repeat(15); // > 300 chars
    const row0 = makeAssistant('msg_0', `${base} A`, {
      timestamp: '2024-01-01T00:00:00.000Z',
      isStreaming: false,
    });
    // Distinct finalized row already in turn 9 at index 1; does not merge with row0 at i=1 because row0 has no turnNumber.
    const row1 = makeAssistant('msg_1', `${base} B`, {
      timestamp: '2024-01-01T00:00:01.000Z',
      isStreaming: false,
      turnNumber: 9,
      metadata: { source: 'row1' },
    });
    // Streaming row in turn 9 merges into row0 (index 0), giving row0 turnNumber 9 while index 1 is already in turn 9's bucket.
    const row2 = makeAssistant('msg_2', `${base} A2`, {
      timestamp: '2024-01-01T00:00:02.000Z',
      isStreaming: true,
      turnNumber: 9,
    });
    // Finalized row in turn 9 must visit index 0 before index 1 (matching O(N^2) ascending prevIdx order) and merge into msg_0, leaving msg_1 untouched.
    const row3 = makeAssistant('msg_3', `${base} A3`, {
      timestamp: '2024-01-01T00:00:03.000Z',
      isStreaming: false,
      turnNumber: 9,
      metadata: { mergedFromRow3: true },
    });

    const deduped = deduplicateAgentMessages([row0, row1, row2, row3]);
    expect(deduped.map((m) => m.id)).toEqual(['msg_0', 'msg_1']);
    expect(deduped[0].turnNumber).toBe(9);
    expect(deduped[0].metadata).toMatchObject({ mergedFromRow3: true });
    expect(deduped[1].metadata).toEqual({ source: 'row1' });
  });
});
