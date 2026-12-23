import { CURRENT_PROTOCOL_VERSION } from '../../../test/current-protocol-version';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentCreateRequest } from '../app-client';

// FAKE transport only: the backend bridge is routed at the shared
// MockBackendTransport fixture so no request ever reaches the user's real
// daemon. Each test scripts a `backend.onRequest(...)` handler and asserts the
// JSON-RPC method + params the client emits (via `backend.requests`) plus how
// the client folds success / error into a MutationResult.
vi.mock('./backend-transport', async () => {
  const mod = await import('../../../test/mocks/backend-transport.mock');
  return mod.mockBackendTransportModule;
});

import {
  BackendError,
  buildErrorPayload,
  installMockBackend,
  resetMockBackend,
  type MockBackendHandle,
} from '../../../test/mocks/backend-transport.mock';
import { LiveAgentsClient, normalizeAgent } from './live-agents-client';
import { isBackgroundAgentSession } from '$shared/utils/agent-scope';

describe('LiveAgentsClient mutations (fake transport)', () => {
  let backend: MockBackendHandle;
  beforeEach(() => {
    backend = installMockBackend();
  });
  afterEach(() => {
    resetMockBackend();
  });

  it.each([
    new Error('connection lost after enqueue'),
    new BackendError(
      buildErrorPayload('INTERNAL_ERROR', 'unclassified server failure', { rpcCode: -32603 }),
    ),
  ])('keeps correlated queue ambiguity throwable for reconciliation: %s', async (failure) => {
    backend.onRequest('agent.queueMessage', () => {
      throw failure;
    });
    await expect(
      new LiveAgentsClient().queue('agent-1', 'later', { messageId: 'submission' }),
    ).rejects.toThrow(failure.message);
  });

  it.each([-32600, -32601, -32602, -32003])(
    'retains proven queue rejection %s for correlated callers',
    async (code) => {
      backend.onRequest('agent.queueMessage', () => {
        throw new BackendError(
          buildErrorPayload('REJECTED', 'request rejected', { rpcCode: code }),
        );
      });
      expect(
        await new LiveAgentsClient().queue('agent-1', 'later', { messageId: 'submission' }),
      ).toEqual({ success: false, error: 'request rejected' });
    },
  );

  it('honors an explicit queue rejection response', async () => {
    backend.onRequest('agent.queueMessage', () => ({ success: false, error: 'queue rejected' }));
    expect(
      await new LiveAgentsClient().queue('agent-1', 'later', { messageId: 'submission' }),
    ).toEqual({ success: false, error: 'queue rejected' });
  });

  it('retains legacy queue transport failure results without a correlated ID', async () => {
    backend.onRequest('agent.queueMessage', () => {
      throw new Error('legacy transport failure');
    });
    expect(await new LiveAgentsClient().queue('agent-1', 'later')).toEqual({
      success: false,
      error: 'legacy transport failure',
    });
  });

  it('queue forwards canonical submission identity and retains recovery correlation', async () => {
    const recoverySources = [
      {
        messageId: 'source',
        submissionIds: ['submission'],
        author: { principalId: 'alice', login: null, displayName: null, avatarUrl: null },
        origin: 'user',
      },
    ];
    const queuedMessage = {
      id: 'retry',
      content: 'combined',
      queuedAt: '2026-10-03T00:00:00Z',
      position: 0,
      author: null,
      recoverySources,
    };
    backend.onRequest('agent.queueMessage', () => ({
      success: true,
      queuedMessage,
      turnId: 'turn',
    }));
    const result = await new LiveAgentsClient().queue('agent-1', 'text', {
      workspaceId: 'workspace',
      messageId: 'submission',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.queueMessage',
      params: {
        agentId: 'agent-1',
        workspaceId: 'workspace',
        content: 'text',
        messageId: 'submission',
      },
    });
    expect(result).toEqual({ success: true, queuedMessage, turnId: 'turn' });
  });

  it('create forwards agent.create with the widened P2-12a params and returns the normalized session', async () => {
    // Daemon returns the full `AgentLite` projection (P2-12a widened §5.5).
    // Unique id so the module-level agentWorkspaceIndex cache does not bleed
    // into the sibling `send` tests below (which expect a cold cache).
    backend.onRequest('agent.create', () => ({
      agent: {
        id: 'agent-p212a-1',
        workspaceId: 'ws-p212a',
        name: 'widened',
        model: 'opus',
        provider: 'auggie',
        status: 'pending',
        createdAt: '2026-06-30T00:00:00.000Z',
        updatedAt: '2026-06-30T00:00:00.000Z',
      },
    }));
    const client = new LiveAgentsClient();

    const request: AgentCreateRequest = {
      workspaceId: 'ws-p212a',
      prompt: 'do the thing',
      model: 'opus',
      specialist: 'implementor',
      name: 'widened',
      // Generated placeholder name — the flag must reach the wire verbatim so
      // the daemon keeps the session self-renameable (§5.5).
      nameExplicitlySet: false,
      // Even when a legacy caller passes an id, it must NOT hit the wire —
      // the daemon assigns the session id.
      agentId: 'agent-legacy-client',
      provider: 'auggie',
      agentType: 'task-loop',
      metadata: { tag: 'unit' },
      workspacePath: '/tmp/wid',
      workspaceContext: { selection: 'note:1' },
    };
    const session = await client.create(request);

    expect(session.id).toBe('agent-p212a-1');
    expect(session.workspaceId).toBe('ws-p212a');
    expect(session.name).toBe('widened');
    expect(backend.requests[0]).toEqual({
      method: 'agent.create',
      params: expect.objectContaining({
        workspaceId: 'ws-p212a',
        model: 'opus',
        specialistId: 'implementor',
        behaviorPrompt: 'do the thing',
        name: 'widened',
        nameExplicitlySet: false,
        provider: 'auggie',
        agentType: 'task-loop',
        metadata: { tag: 'unit' },
        workspacePath: '/tmp/wid',
        workspaceContext: { selection: 'note:1' },
        idempotencyKey: expect.any(String),
      }),
    });
    // The client-supplied agentId is dropped before the request is sent.
    expect(backend.requests[0]?.params).not.toHaveProperty('agentId');
  });

  it('create forwards reasoningEffort when supplied (Option B session field, §5.5)', async () => {
    backend.onRequest('agent.create', () => ({
      agent: { id: 'agent-effort-1', workspaceId: 'ws-p212a', status: 'pending' },
    }));
    const client = new LiveAgentsClient();

    await client.create({
      workspaceId: 'ws-p212a',
      model: 'gpt-5.3-codex',
      reasoningEffort: 'xhigh',
    });

    expect(backend.requests[0]?.params).toEqual(
      expect.objectContaining({ model: 'gpt-5.3-codex', reasoningEffort: 'xhigh' }),
    );
  });

  it.each(['implementor', null])(
    'create remembers only an explicit successful specialist choice: %s',
    async (specialist) => {
      backend.onRequest('agent.create', () => ({
        agent: {
          id: 'remembered-agent',
          workspaceId: 'ws-memory',
          name: 'Chosen',
          status: 'pending',
        },
      }));
      const client = new LiveAgentsClient();
      const result = await client.create({
        workspaceId: 'ws-memory',
        specialist,
        rememberSpecialist: true,
      });
      expect(backend.requests[0]).toEqual({
        method: 'agent.create',
        params: {
          workspaceId: 'ws-memory',
          specialistId: specialist,
          rememberSpecialist: true,
          idempotencyKey: expect.any(String),
        },
      });
      expect(result.id).toBe('remembered-agent');
    },
  );

  it('create forwards nameExplicitlySet:true verbatim (user-chosen name)', async () => {
    backend.onRequest('agent.create', () => ({
      agent: { id: 'agent-explicit-1', workspaceId: 'ws-p212a', status: 'pending' },
    }));
    const client = new LiveAgentsClient();

    await client.create({
      workspaceId: 'ws-p212a',
      name: 'My Chosen Name',
      nameExplicitlySet: true,
    });

    expect(backend.requests[0]?.params).toEqual(
      expect.objectContaining({ name: 'My Chosen Name', nameExplicitlySet: true }),
    );
  });

  it('create omits absent optional params (backward-compat with the pre-P2-12a callers)', async () => {
    backend.onRequest('agent.create', () => ({
      agent: { id: 'agent-p212a-2', workspaceId: 'ws-p212a', status: 'pending' },
    }));
    const client = new LiveAgentsClient();

    await client.create({ workspaceId: 'ws-p212a' });

    const params = backend.requests[0]?.params as Record<string, unknown>;
    expect(params.workspaceId).toBe('ws-p212a');
    expect(params.idempotencyKey).toEqual(expect.any(String));
    // Every optional param stays off the wire when the caller didn't supply it.
    for (const key of [
      'model',
      'reasoningEffort',
      'specialistId',
      'behaviorPrompt',
      'name',
      'nameExplicitlySet',
      'agentId',
      'provider',
      'agentType',
      'metadata',
      'workspacePath',
      'workspaceContext',
    ]) {
      expect(params).not.toHaveProperty(key);
    }
  });

  it('create throws when the daemon response lacks the daemon-assigned agent.id', async () => {
    // The daemon-assigned id is the only way to address follow-up sends —
    // a missing/empty id must fail loudly, not coerce into an empty session key.
    backend.onRequest('agent.create', () => ({
      agent: { workspaceId: 'ws-p212a', status: 'pending' },
    }));
    const client = new LiveAgentsClient();

    await expect(client.create({ workspaceId: 'ws-p212a' })).rejects.toThrow(
      /missing daemon-assigned agent\.id/,
    );
  });

  it('send forwards agent.sendMessage with workspaceId + minted messageId', async () => {
    // First backend call resolves the agent (priming workspaceId cache);
    // second is the actual agent.sendMessage mutation.
    backend.onRequest('agent.get', () => ({ agent: { id: 'agent-1', workspaceId: 'ws-1' } }));
    backend.onRequest('agent.sendMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.send('agent-1', 'hi')).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({ method: 'agent.get', params: { agentId: 'agent-1' } });
    expect(backend.requests[1]).toEqual({
      method: 'agent.sendMessage',
      params: expect.objectContaining({
        agentId: 'agent-1',
        content: 'hi',
        workspaceId: 'ws-1',
        messageId: expect.any(String),
      }),
    });
  });

  it('send reuses the cached workspaceId from a prior list/get without re-fetching', async () => {
    // Prime the cache via list().
    backend.onRequest('agent.list', () => ({
      agents: [{ id: 'agent-1', workspaceId: 'ws-1', name: 'A1', status: 'idle' }],
    }));
    backend.onRequest('agent.sendMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();
    await client.list('ws-1');

    expect(await client.send('agent-1', 'hi')).toEqual({ success: true });

    // Exactly two backend calls total: the priming list and the sendMessage.
    expect(backend.requests).toHaveLength(2);
    expect(backend.requests.at(-1)).toEqual({
      method: 'agent.sendMessage',
      params: expect.objectContaining({ agentId: 'agent-1', content: 'hi', workspaceId: 'ws-1' }),
    });
  });

  it("send fails cleanly when the agent's workspace cannot be resolved", async () => {
    // agent.get returns nothing -> resolver returns null -> send refuses to fire
    // a malformed agent.sendMessage.
    backend.onRequest('agent.get', () => null);
    const client = new LiveAgentsClient();

    const result = await client.send('agent-ghost', 'hi');
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/agent-ghost/);
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0]).toEqual({
      method: 'agent.get',
      params: { agentId: 'agent-ghost' },
    });
  });

  it('queue forwards agent.queueMessage and surfaces the returned queuedMessage', async () => {
    const queuedMessage = {
      id: 'qm-1',
      content: 'later',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
    };
    backend.onRequest('agent.queueMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    const result = await client.queue('agent-1', 'later');
    expect(result).toEqual({ success: true, queuedMessage });
    expect(backend.requests[0]).toEqual({
      method: 'agent.queueMessage',
      params: { agentId: 'agent-1', content: 'later' },
    });
  });

  it('queue still succeeds when the daemon omits queuedMessage', async () => {
    backend.onRequest('agent.queueMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.queue('agent-1', 'later')).toEqual({ success: true });
  });

  it('queue surfaces the top-level turnId from the §5.5 response (monorepo#1057)', async () => {
    const queuedMessage = {
      id: 'qm-1',
      content: 'later',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
      turnId: 'qm-1',
    };
    backend.onRequest('agent.queueMessage', () => ({
      success: true,
      queuedMessage,
      turnId: 'qm-1',
    }));
    const client = new LiveAgentsClient();

    const result = await client.queue('agent-1', 'later');
    expect(result).toEqual({ success: true, queuedMessage, turnId: 'qm-1' });
  });

  it('queue falls back to queuedMessage.turnId when the top-level field is absent', async () => {
    const queuedMessage = {
      id: 'qm-2',
      content: 'later',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
      turnId: 'turn-preserved',
    };
    backend.onRequest('agent.queueMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    const result = await client.queue('agent-1', 'later');
    expect(result.turnId).toBe('turn-preserved');
  });

  it('queue forwards imageBlocks on agent.queueMessage params when supplied (§5.5)', async () => {
    // PROTOCOL §5.5: agent.queueMessage accepts optional imageBlocks; the
    // daemon persists them on the QueuedMessage so queued attachments
    // survive queue-on-send. The seam forwards them verbatim.
    const imageBlocks = [{ type: 'image' as const, data: 'aGVsbG8=', mimeType: 'image/png' }];
    const queuedMessage = {
      id: 'qm-img-1',
      content: 'later with image',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
      imageBlocks,
    };
    backend.onRequest('agent.queueMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    const result = await client.queue('agent-1', 'later with image', { imageBlocks });
    expect(result).toEqual({ success: true, queuedMessage });
    expect(backend.requests[0]).toEqual({
      method: 'agent.queueMessage',
      params: { agentId: 'agent-1', content: 'later with image', imageBlocks },
    });
  });

  it('queue forwards messageMetadata on agent.queueMessage params when supplied (§5.5)', async () => {
    // The Q&A wizard's answer tag must survive queue-on-send so the daemon
    // resolves the pending set when the queued entry drains.
    const messageMetadata = { type: 'question_answers', answeredQuestionsMessageId: 'msg-q1' };
    const queuedMessage = {
      id: 'qm-meta-1',
      content: 'Q: Auth method\nA: OAuth',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
      messageMetadata,
    };
    backend.onRequest('agent.queueMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    const result = await client.queue('agent-1', 'Q: Auth method\nA: OAuth', { messageMetadata });
    expect(result).toEqual({ success: true, queuedMessage });
    expect(backend.requests[0]).toEqual({
      method: 'agent.queueMessage',
      params: { agentId: 'agent-1', content: 'Q: Auth method\nA: OAuth', messageMetadata },
    });
  });

  it('queue omits the imageBlocks key entirely when no images are supplied', async () => {
    backend.onRequest('agent.queueMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();

    await client.queue('agent-1', 'no images', {});
    expect(backend.requests[0]).toEqual({
      method: 'agent.queueMessage',
      params: { agentId: 'agent-1', content: 'no images' },
    });
    expect('imageBlocks' in (backend.requests[0]?.params as object)).toBe(false);
    expect('messageMetadata' in (backend.requests[0]?.params as object)).toBe(false);
  });

  it('removeQueued forwards agent.removeQueuedMessage with PROTOCOL §5.5 params and folds the idempotent BE body into success', async () => {
    // PROTOCOL §5.5: the daemon's agent.removeQueuedMessage ALWAYS returns
    // `{ success: true }`, including when the messageId is unknown or the
    // queue is empty. The seam folds that into the uniform MutationResult.
    backend.onRequest('agent.removeQueuedMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.removeQueued('agent-1', 'qm-1');
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.removeQueuedMessage',
      params: { agentId: 'agent-1', messageId: 'qm-1' },
    });
  });

  it('removeQueued surfaces a transport failure as a non-success MutationResult (no throw)', async () => {
    backend.onRequest('agent.removeQueuedMessage', () => {
      throw new Error('ipc boom');
    });
    const client = new LiveAgentsClient();

    const result = await client.removeQueued('agent-1', 'qm-1');
    expect(result.success).toBe(false);
    expect(result.error).toContain('ipc boom');
  });

  it('editQueued forwards agent.editQueuedMessage with §5.5 params (editing omitted when absent) and surfaces the queuedMessage', async () => {
    // PROTOCOL §5.5: `{ agentId, messageId, content, editing? }` →
    // `{ success, queuedMessage }` (same QueuedMessage shape as queueMessage).
    const queuedMessage = {
      id: 'qm-1',
      content: 'edited',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
    };
    backend.onRequest('agent.editQueuedMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    const result = await client.editQueued('agent-1', 'qm-1', 'edited');
    expect(result).toEqual({ success: true, queuedMessage });
    expect(backend.requests[0]).toEqual({
      method: 'agent.editQueuedMessage',
      params: { agentId: 'agent-1', messageId: 'qm-1', content: 'edited' },
    });
    // No explicit `editing: undefined` on the wire — the daemon router's
    // opt_value lookup must see the param as absent.
    expect(backend.requests[0]?.params).not.toHaveProperty('editing');
  });

  it('editQueued forwards editing:true (STAB-27 hold) and editing:false (release) explicitly', async () => {
    const queuedMessage = {
      id: 'qm-1',
      content: 'held',
      queuedAt: '2026-06-29T00:00:00.000Z',
      position: 0,
      editing: true,
    };
    backend.onRequest('agent.editQueuedMessage', () => ({ success: true, queuedMessage }));
    const client = new LiveAgentsClient();

    await client.editQueued('agent-1', 'qm-1', 'held', true);
    await client.editQueued('agent-1', 'qm-1', 'released', false);

    expect(backend.requests[0]).toEqual({
      method: 'agent.editQueuedMessage',
      params: { agentId: 'agent-1', messageId: 'qm-1', content: 'held', editing: true },
    });
    expect(backend.requests[1]).toEqual({
      method: 'agent.editQueuedMessage',
      params: { agentId: 'agent-1', messageId: 'qm-1', content: 'released', editing: false },
    });
  });

  it('editQueued still succeeds when the daemon omits queuedMessage', async () => {
    backend.onRequest('agent.editQueuedMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.editQueued('agent-1', 'qm-1', 'edited')).toEqual({ success: true });
  });

  it('editQueued folds a raw BackendError into {success:false,error} (design §5 risk 2: no {success,data} unwrap anymore)', async () => {
    // The retired renderer proxy unwrapped `{success,data}` envelopes; the
    // seam now sees the raw BackendError a daemon rejection throws (§9). The
    // ChatPanel error branch reads `result.error`, so the daemon message must
    // land there verbatim and the call must NOT throw.
    backend.onRequest('agent.editQueuedMessage', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'not found: queued message', { rpcCode: -32602 }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.editQueued('agent-1', 'qm-gone', 'edited');
    expect(result).toEqual({ success: false, error: 'not found: queued message' });
  });

  it.each([
    { queued: false, turnId: 'batch-turn' },
    { queued: true },
    { queued: true, quarantined: true },
  ])('sends one snapshot batch and preserves its outcome: %j', async (outcome) => {
    backend.onRequest('client.hello', () => ({
      server: { protocolVersion: CURRENT_PROTOCOL_VERSION },
    }));
    const response = { success: true, messageIds: ['first', 'second'], ...outcome };
    backend.onRequest('agent.sendQueuedMessagesNow', () => response);
    const result = await new LiveAgentsClient().sendQueuedMessagesNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageIds: ['first', 'second'],
    });
    expect(backend.requests).toEqual([
      { method: 'client.hello', params: {} },
      {
        method: 'agent.sendQueuedMessagesNow',
        params: { agentId: 'agent-1', workspaceId: 'ws-1', messageIds: ['first', 'second'] },
      },
    ]);
    expect(result).toEqual(response);
  });

  it('preserves batch rejection without falling back to individual sends', async () => {
    backend.onRequest('client.hello', () => ({
      server: { protocolVersion: CURRENT_PROTOCOL_VERSION },
    }));
    backend.onRequest('agent.sendQueuedMessagesNow', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'message is held', { rpcCode: -32602 }),
      );
    });
    const result = await new LiveAgentsClient().sendQueuedMessagesNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageIds: ['held'],
    });
    expect(result).toEqual({ success: false, error: expect.stringContaining('message is held') });
    expect(backend.requests.map((request) => request.method)).toEqual([
      'client.hello',
      'agent.sendQueuedMessagesNow',
    ]);
  });

  // protocol-version-ok: batch delivery was added in protocol 13.1; 407 uses 11.3.
  it.each(['11.3', '13.0', undefined, '13.1-preview'])(
    'gates batch delivery on older or unconfirmed protocol %s while keeping individual delivery',
    async (protocolVersion) => {
      backend.onRequest('client.hello', () => ({ server: { protocolVersion } }));
      backend.onRequest('agent.sendQueuedMessageNow', () => ({ success: true, queued: false }));
      const client = new LiveAgentsClient();
      const result = await client.sendQueuedMessagesNow({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        messageIds: ['first', 'second'],
      });
      expect(result).toEqual({ success: false, error: expect.stringContaining('individual') });
      expect(backend.requests.map((request) => request.method)).toEqual(['client.hello']);
      expect(
        await client.sendQueuedNow({ agentId: 'agent-1', workspaceId: 'ws-1', messageId: 'first' }),
      ).toEqual({ success: true, queued: false });
      expect(backend.requests.at(-1)?.method).toBe('agent.sendQueuedMessageNow');
    },
  );

  it('does not attempt a batch when handshake metadata is unavailable', async () => {
    backend.onRequest('client.hello', () => {
      throw new Error('disconnected');
    });
    expect(
      await new LiveAgentsClient().sendQueuedMessagesNow({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        messageIds: ['first', 'second'],
      }),
    ).toMatchObject({ success: false });
    expect(backend.requests.map((request) => request.method)).toEqual(['client.hello']);
  });

  it('sendQueuedNow forwards agent.sendQueuedMessageNow with §5.5 params and folds the daemon body into success', async () => {
    // PROTOCOL §5.5: `{ agentId, workspaceId, messageId }` →
    // `{ success, queued: false, messageId }` (atomic dequeue + interrupt send).
    backend.onRequest('agent.sendQueuedMessageNow', () => ({
      success: true,
      queued: false,
      messageId: 'qm-9',
    }));
    const client = new LiveAgentsClient();

    const result = await client.sendQueuedNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'qm-9',
    });

    expect(result.success).toBe(true);
    expect(backend.requests[0]).toEqual({
      method: 'agent.sendQueuedMessageNow',
      params: {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        messageId: 'qm-9',
      },
    });
  });

  it('sendQueuedNow surfaces the delivered arm\u2019s turnId (monorepo#1057)', async () => {
    // §5.5: the delivered arm is `{ success: true, queued: false, messageId,
    // turnId }` — this path emits NO agent:queue:processing event, so the
    // RPC's turnId is the promotion signal the caller dispatches from.
    backend.onRequest('agent.sendQueuedMessageNow', () => ({
      success: true,
      queued: false,
      messageId: 'qm-9',
      turnId: 'turn-preserved',
    }));
    const client = new LiveAgentsClient();

    const result = await client.sendQueuedNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'qm-9',
    });
    expect(result).toEqual({ success: true, queued: false, turnId: 'turn-preserved' });
  });

  it('sendQueuedNow folds the -32602 missing-entry rejection into {success:false,error} (no throw)', async () => {
    // NOT idempotent (§5.5): an already-drained/removed entry rejects with
    // -32602 — the seam folds it into a MutationResult instead of throwing.
    backend.onRequest('agent.sendQueuedMessageNow', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'not found: queued message', { rpcCode: -32602 }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.sendQueuedNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'qm-gone',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found: queued message');
  });

  it('sendQueuedNow flags a steer-unsupported refusal of mode "steer" only', async () => {
    const requests: unknown[] = [];
    backend.onRequest('agent.sendQueuedMessageNow', (params) => {
      requests.push(params);
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'agent cannot take a steer', {
          rpcCode: -32602,
          data: { code: 'steer-unsupported', agentId: 'agent-1' },
        }),
      );
    });
    const client = new LiveAgentsClient();
    const base = { agentId: 'agent-1', workspaceId: 'ws-1', messageId: 'qm-1' };

    const steer = await client.sendQueuedNow({ ...base, mode: 'steer' });
    expect(steer).toMatchObject({ success: false, steerUnsupported: true });
    expect(requests[0]).toMatchObject({ ...base, mode: 'steer' });

    const plain = await client.sendQueuedNow(base);
    expect(plain.success).toBe(false);
    expect(plain).not.toHaveProperty('steerUnsupported');
    expect(requests[1]).not.toHaveProperty('mode');
  });

  it('sendQueuedNow does NOT surface a turnId on the slot-race restore arm (no queuedMessage fallback)', async () => {
    // §5.5 slot-race arm: `{ success: true, queued: true, queuedMessage }` —
    // the entry was RESTORED at the queue front, not delivered. Unlike
    // `queue()`, this method must not fall back to `queuedMessage.turnId`:
    // a restore surfaced as a delivery would promote the parked record.
    backend.onRequest('agent.sendQueuedMessageNow', () => ({
      success: true,
      queued: true,
      queuedMessage: {
        id: 'qm-9',
        content: 'held',
        queuedAt: '2026-01-01T00:00:00.000Z',
        position: 0,
        turnId: 'turn-restored',
      },
    }));
    const client = new LiveAgentsClient();

    const result = await client.sendQueuedNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'qm-9',
    });
    expect(result).toEqual({
      success: true,
      queued: true,
      queuedMessage: {
        id: 'qm-9',
        content: 'held',
        queuedAt: '2026-01-01T00:00:00.000Z',
        position: 0,
        turnId: 'turn-restored',
      },
    });
  });

  it('preserves quarantined send-now outcomes and the stored attachments without promoting a turn', async () => {
    const queuedMessage = {
      id: 'qm-9',
      content: 'review',
      position: 0,
      queuedAt: '2026-01-01T00:00:00.000Z',
      turnId: 'turn-restored',
      imageBlocks: [{ type: 'image', attachmentId: 'synthetic-image' }],
      fileBlocks: [{ type: 'file', attachmentId: 'synthetic-file', fileName: 'fixture.txt' }],
    };
    backend.onRequest('agent.sendQueuedMessageNow', () => ({
      success: true,
      queued: true,
      quarantined: true,
      queuedMessage,
    }));
    const client = new LiveAgentsClient();
    expect(
      await client.sendQueuedNow({ agentId: 'agent-1', workspaceId: 'ws-1', messageId: 'qm-9' }),
    ).toEqual({ success: true, queued: true, quarantined: true, queuedMessage });
    expect(backend.requests).toEqual([
      {
        method: 'agent.sendQueuedMessageNow',
        params: {
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          messageId: 'qm-9',
        },
      },
    ]);
  });

  it('sendQueuedNow folds JSON-RPC "Internal error" + data.detail into the error like runMutation', async () => {
    // Regression: extracting turnId bypassed runMutation, which must not lose
    // the shared mutationErrorMessage shaping (generic "Internal error"
    // messages fold in `data.detail` so toasts stay actionable).
    backend.onRequest('agent.sendQueuedMessageNow', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'Internal error', {
          rpcCode: -32603,
          data: { detail: 'queue store unavailable' },
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.sendQueuedNow({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'qm-9',
    });
    expect(result).toEqual({ success: false, error: 'Internal error: queue store unavailable' });
  });

  it('getQueue forwards agent.getQueue and returns the daemon queue array verbatim (incl. messageMetadata)', async () => {
    // PROTOCOL §5.5/§6.6: `{ agentId }` → `{ success, queue: QueuedMessage[] }`.
    // Entries may carry optional opaque `messageMetadata` — passed through
    // untouched (thin-presenter rule: no healing/normalizing).
    const queue = [
      { id: 'q-1', content: 'a', position: 0, queuedAt: '2026-01-01T00:00:00.000Z' },
      {
        id: 'q-2',
        content: '[WORKSPACE EVENTS] woken by 1 event(s)',
        position: 1,
        queuedAt: '2026-01-01T00:00:01.000Z',
        messageMetadata: { type: 'event_notification', eventCount: 1 },
      },
    ];
    backend.onRequest('agent.getQueue', () => ({ success: true, queue }));
    const client = new LiveAgentsClient();

    const result = await client.getQueue('agent-1');
    expect(result).toEqual(queue);
    expect(backend.requests[0]).toEqual({
      method: 'agent.getQueue',
      params: { agentId: 'agent-1' },
    });
  });

  it('retains portable author snapshots and opaque provenance on queue reads and scrollback pages', async () => {
    const author = {
      principalId: null,
      login: 'same',
      displayName: null,
      avatarUrl: null,
      identity: { provider: 'gitlab', host: 'one.example', externalUserId: '42' },
    };
    const metadata = {
      humanAuthor: { sourcePrincipalId: 'local-collision' },
      originalMetadata: ['inert'],
    };
    const queue = [
      {
        id: 'portable',
        content: '  body\n',
        queuedAt: '2026-01-01T00:00:00Z',
        position: 0,
        author,
        messageMetadata: metadata,
      },
    ];
    const messages = [
      {
        id: 'portable',
        role: 'user',
        timestamp: '2026-01-01T00:00:00Z',
        author,
        metadata,
        contentBlocks: [{ type: 'text', text: '  body\n' }],
      },
    ];
    backend.onRequest('agent.getQueue', () => ({ success: true, queue }));
    backend.onRequest('agent.getConversation', () => ({
      messages,
      truncated: false,
      totalMessages: 1,
      nextToken: null,
    }));
    const before = JSON.stringify({ queue, messages });
    const client = new LiveAgentsClient();
    expect(await client.getQueue('agent-1')).toEqual(queue);
    expect((await client.getConversation('agent-1', 100, 'older')).messages).toEqual(messages);
    expect(backend.requests).toEqual([
      { method: 'agent.getQueue', params: { agentId: 'agent-1' } },
      {
        method: 'agent.getConversation',
        params: { agentId: 'agent-1', limit: 100, nextToken: 'older', projection: 'slim' },
      },
    ]);
    expect(JSON.stringify({ queue, messages })).toBe(before);
  });

  it('getQueue follows nextToken on a paging daemon and returns the whole queue', async () => {
    backend.onRequest('agent.getQueue', (params) => {
      const token = (params as { nextToken?: string }).nextToken;
      return token === 'q2'
        ? { success: true, queue: [{ id: 'm2' }], queueLength: 2, nextToken: null }
        : { success: true, queue: [{ id: 'm1' }], queueLength: 2, nextToken: 'q2' };
    });
    const client = new LiveAgentsClient();

    expect(await client.getQueue('agent-1', 'ws-1')).toEqual([{ id: 'm1' }, { id: 'm2' }]);
    expect(backend.requests).toEqual([
      { method: 'agent.getQueue', params: { agentId: 'agent-1', workspaceId: 'ws-1' } },
      {
        method: 'agent.getQueue',
        params: { agentId: 'agent-1', workspaceId: 'ws-1', nextToken: 'q2' },
      },
    ]);
  });

  it('listWithMeta follows nextToken and keeps the first page counts', async () => {
    backend.onRequest('agent.list', (params) => {
      const token = (params as { nextToken?: string }).nextToken;
      return token === 'p2'
        ? { agents: [{ id: 'agent-b', workspaceId: 'ws-1' }], retiredCount: 0, nextToken: null }
        : { agents: [{ id: 'agent-a', workspaceId: 'ws-1' }], retiredCount: 4, nextToken: 'p2' };
    });
    const client = new LiveAgentsClient();

    const result = await client.listWithMeta('ws-1');
    expect(result.agents.map((a) => a.id)).toEqual(['agent-a', 'agent-b']);
    expect(result.retiredCount).toBe(4);
    expect(backend.requests.map((r) => r.params)).toEqual([
      { workspaceId: 'ws-1' },
      { workspaceId: 'ws-1', nextToken: 'p2' },
    ]);
  });

  it('getQueue returns [] when the daemon body omits queue', async () => {
    backend.onRequest('agent.getQueue', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.getQueue('agent-1')).toEqual([]);
  });

  it('getQueue propagates a BackendError rejection (read seam — callers handle it)', async () => {
    backend.onRequest('agent.getQueue', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'not found: agent session', { rpcCode: -32004 }),
      );
    });
    const client = new LiveAgentsClient();

    await expect(client.getQueue('agent-ghost')).rejects.toMatchObject({
      name: 'BackendError',
      message: 'not found: agent session',
      rpcCode: -32004,
    });
  });

  it('editAndRegenerate forwards agent.editAndRegenerate with §5.5 params (model omitted when absent)', async () => {
    // PROTOCOL §5.5 (catalog-parity extension): agent.editAndRegenerate takes
    // { agentId, messageId, content, workspaceId, model? } and returns
    // { success, queued: false, messageId, truncatedCount }. The seam folds the
    // body into a uniform MutationResult and must NOT send an explicit
    // `model: undefined` the daemon would reject.
    backend.onRequest('agent.editAndRegenerate', () => ({
      success: true,
      queued: false,
      messageId: 'user-msg-new',
      truncatedCount: 3,
    }));
    const client = new LiveAgentsClient();

    const result = await client.editAndRegenerate({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'msg-edit-1',
      content: 'edited text',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.editAndRegenerate',
      params: {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        messageId: 'msg-edit-1',
        content: 'edited text',
      },
    });
  });

  it('editAndRegenerate forwards the per-request model override when supplied', async () => {
    backend.onRequest('agent.editAndRegenerate', () => ({
      success: true,
      queued: false,
      messageId: 'user-msg-new',
      truncatedCount: 1,
    }));
    const client = new LiveAgentsClient();

    await client.editAndRegenerate({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'msg-edit-1',
      content: 'edited text',
      model: 'opus',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.editAndRegenerate',
      params: expect.objectContaining({ model: 'opus' }),
    });
  });

  it('editAndRegenerate surfaces a daemon rejection as a non-success MutationResult (no throw)', async () => {
    // Unknown / non-user messageIds are rejected with -32602 BEFORE any state
    // changes (transcript untouched) per the §5.5 contract.
    backend.onRequest('agent.editAndRegenerate', () => {
      throw new Error('Invalid params: messageId does not reference a user message');
    });
    const client = new LiveAgentsClient();

    const result = await client.editAndRegenerate({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'msg-not-user',
      content: 'edited text',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('messageId does not reference a user message');
  });

  it('stop forwards agent.stop with §5.5 params and folds the ack into success', async () => {
    // PROTOCOL §5.5: agent.stop takes `{ agentId }` and acks `{ success: true }`
    // — the daemon cancels the in-flight stream and emits the terminal
    // `agent:stream:end` (§7), so the ack body carries nothing else.
    backend.onRequest('agent.stop', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.stop('agent-1')).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({ method: 'agent.stop', params: { agentId: 'agent-1' } });
  });

  it('stop surfaces a transport failure as a non-success MutationResult (no throw)', async () => {
    backend.onRequest('agent.stop', () => {
      throw new Error('stop boom');
    });
    const client = new LiveAgentsClient();

    const result = await client.stop('agent-1');
    expect(result.success).toBe(false);
    expect(result.error).toContain('stop boom');
  });

  it('cancelSubscriptions forwards the unscoped §5.5 request with no optional keys on the wire', async () => {
    // PROTOCOL §5.5: unscoped agent.cancelSubscriptions takes exactly
    // `{ agentId, workspaceId }` — a present-but-non-string subscriptionId /
    // groupId is rejected with -32602, so undefined must never be serialized.
    backend.onRequest('agent.cancelSubscriptions', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.cancelSubscriptions({ agentId: 'agent-1', workspaceId: 'ws-1' });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.cancelSubscriptions',
      params: { agentId: 'agent-1', workspaceId: 'ws-1' },
    });
  });

  it('cancelSubscriptions forwards subscriptionId scoping (§5.5 scoped watch cancel)', async () => {
    backend.onRequest('agent.cancelSubscriptions', () => ({ success: true }));
    const client = new LiveAgentsClient();

    await client.cancelSubscriptions({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      subscriptionId: 'watch-1',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.cancelSubscriptions',
      params: { agentId: 'agent-1', workspaceId: 'ws-1', subscriptionId: 'watch-1' },
    });
  });

  it('cancelSubscriptions forwards groupId scoping (§5.5 scoped group cancel)', async () => {
    backend.onRequest('agent.cancelSubscriptions', () => ({ success: true }));
    const client = new LiveAgentsClient();

    await client.cancelSubscriptions({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      groupId: 'grp-1',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.cancelSubscriptions',
      params: { agentId: 'agent-1', workspaceId: 'ws-1', groupId: 'grp-1' },
    });
  });

  it('cancelSubscriptions folds an unknown-id -32602 rejection into a non-success result', async () => {
    // PROTOCOL §5.5: an id that does not name a watch/group owned by agentId
    // rejects with -32602 BEFORE anything is removed (all-or-nothing).
    backend.onRequest('agent.cancelSubscriptions', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'unknown subscription id: watch-missing', {
          rpcCode: -32602,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.cancelSubscriptions({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      subscriptionId: 'watch-missing',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('unknown subscription id');
  });

  it('dismissQuestions forwards agent.dismissQuestions with §5.5 params and folds the ack into success', async () => {
    // PROTOCOL §5.5: agent.dismissQuestions takes `{ agentId, workspaceId,
    // messageId }` (all required) and returns `{ success: true,
    // dismissedQuestionsMessageId }`. The daemon persists the marker in
    // session metadata (survives reload) and emits `agent:updated`.
    backend.onRequest('agent.dismissQuestions', () => ({
      success: true,
      dismissedQuestionsMessageId: 'msg-q1',
    }));
    const client = new LiveAgentsClient();

    const result = await client.dismissQuestions({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'msg-q1',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.dismissQuestions',
      params: { agentId: 'agent-1', workspaceId: 'ws-1', messageId: 'msg-q1' },
    });
  });

  it('dismissQuestions folds a daemon NotFound rejection into {success:false,error} (no throw)', async () => {
    // Workspace mismatch / unknown agent rejects with NotFound (-32004) per
    // the §5.5 contract — the mutation seam never throws.
    backend.onRequest('agent.dismissQuestions', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'not found: agent session agent-x', {
          rpcCode: -32004,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.dismissQuestions({
      agentId: 'agent-x',
      workspaceId: 'ws-1',
      messageId: 'msg-q1',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found: agent session');
  });

  it('resolveProposal forwards agent.resolveProposal with §5.5 params and folds the ack into success', async () => {
    // PROTOCOL §5.5: agent.resolveProposal takes `{ workspaceId, agentId,
    // proposalId, outcome }` plus optional `detail`, removes the id from the
    // session-metadata `pendingProposals` set, persists the resolution, and
    // emits `agent:updated`. `detail` must be ABSENT when unset — never an
    // explicit `undefined` on the wire.
    backend.onRequest('agent.resolveProposal', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.resolveProposal({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      proposalId: 'toolu-apply-1',
      outcome: 'dismissed',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.resolveProposal',
      params: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        proposalId: 'toolu-apply-1',
        outcome: 'dismissed',
      },
    });
    expect('detail' in (backend.requests[0]!.params as Record<string, unknown>)).toBe(false);
  });

  it('resolveRpcProposal sends the decision and returns the per-call items', async () => {
    const items = [
      { index: 0, backend: 'local', method: 'workspace.archive', status: 'done', result: {} },
      { index: 1, backend: 'local', method: 'workspace.archive', status: 'skipped' },
    ];
    backend.onRequest('agent.resolveRpcProposal', () => ({
      success: true,
      proposalId: 'rpc-1',
      outcome: 'applied',
      items,
    }));
    const client = new LiveAgentsClient();

    const result = await client.resolveRpcProposal({
      agentId: 'agent-1',
      workspaceId: '__chief__',
      proposalId: 'rpc-1',
      decision: 'approve',
    });
    expect(result).toEqual({ success: true, outcome: 'applied', items });
    expect(backend.requests[0]).toEqual({
      method: 'agent.resolveRpcProposal',
      params: {
        workspaceId: '__chief__',
        agentId: 'agent-1',
        proposalId: 'rpc-1',
        decision: 'approve',
      },
      // Covers the daemon's 10-minute approval run bound.
      options: { timeoutMs: 660_000 },
    });
  });

  it('resolveRpcProposal folds a daemon refusal into {success:false,error}', async () => {
    backend.onRequest('agent.resolveRpcProposal', () => {
      throw new BackendError(buildErrorPayload('BACKEND_ERROR', 'Conflict', { rpcCode: -32005 }));
    });
    const client = new LiveAgentsClient();

    const result = await client.resolveRpcProposal({
      agentId: 'agent-1',
      workspaceId: '__chief__',
      proposalId: 'rpc-1',
      decision: 'reject',
    });
    expect(result.success).toBe(false);
  });

  it('resolveProposal forwards the applied outcome with detail on the wire', async () => {
    backend.onRequest('agent.resolveProposal', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.resolveProposal({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      proposalId: 'toolu-apply-2',
      outcome: 'applied',
      detail: 'created workspace ws-new',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.resolveProposal',
      params: {
        workspaceId: 'ws-1',
        agentId: 'agent-1',
        proposalId: 'toolu-apply-2',
        outcome: 'applied',
        detail: 'created workspace ws-new',
      },
    });
  });

  it('resolveProposal folds a daemon NotFound rejection into {success:false,error} (no throw)', async () => {
    // Workspace mismatch / unknown agent rejects with NotFound (-32004) per
    // the §5.5 contract — the mutation seam never throws.
    backend.onRequest('agent.resolveProposal', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'not found: agent session agent-x', {
          rpcCode: -32004,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.resolveProposal({
      agentId: 'agent-x',
      workspaceId: 'ws-1',
      proposalId: 'toolu-apply-1',
      outcome: 'dismissed',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found: agent session');
  });

  it('markSeen forwards agent.markSeen with §5.5 params and folds the ack into success', async () => {
    // PROTOCOL §5.5: agent.markSeen takes `{ workspaceId, agentId,
    // messageId }` (all required) and returns `{ success: true,
    // lastSeenMessageId }`. The daemon persists the marker in session
    // metadata (served on AgentLite) and emits `agent:updated`.
    backend.onRequest('agent.markSeen', () => ({
      success: true,
      lastSeenMessageId: 'msg-9',
    }));
    const client = new LiveAgentsClient();

    const result = await client.markSeen({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      messageId: 'msg-9',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.markSeen',
      params: { workspaceId: 'ws-1', agentId: 'agent-1', messageId: 'msg-9' },
    });
  });

  it('markSeen folds a daemon NotFound rejection into {success:false,error} (no throw)', async () => {
    // Workspace mismatch / unknown agent rejects with NotFound (-32004) —
    // the mutation seam never throws (the trigger is fire-and-forget).
    backend.onRequest('agent.markSeen', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'not found: agent session agent-x', {
          rpcCode: -32004,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.markSeen({
      agentId: 'agent-x',
      workspaceId: 'ws-1',
      messageId: 'msg-9',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found: agent session');
  });

  it('setReasoningEffort forwards agent.update with the reasoningEffort change (§5.5)', async () => {
    // Option B: reasoningEffort is a first-class session field mutated via
    // the agent.update partial writer's `changes` object. The daemon
    // persists it and emits `agent:updated`.
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.setReasoningEffort({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: 'high',
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.update',
      params: {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        changes: { reasoningEffort: 'high' },
      },
    });
  });

  it('setReasoningEffort forwards an explicit null to clear back to the provider default', async () => {
    // null is a meaningful wire value ("reset to provider default"), not an
    // omitted key — it must reach the changes object verbatim.
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.setReasoningEffort({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: null,
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]?.params).toEqual({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      changes: { reasoningEffort: null },
    });
  });

  it.each([
    [true, false],
    [false, false],
    [true, true],
    [false, true],
  ])(
    'persists background=%s and reloads (legacy top-level=%s)',
    async (isBackground, legacyTopLevel) => {
      let persisted = !isBackground;
      const row = () => ({
        id: 'agent-mode',
        workspaceId: 'ws-mode',
        name: 'Mode fixture',
        status: 'active',
        parentAgentId: 'parent',
        ...(legacyTopLevel ? { isBackground: persisted } : {}),
        metadata: {
          isBackground: legacyTopLevel ? !persisted : persisted,
          taskNoteId: 'task-note',
          createdByAgentId: 'parent',
        },
        createdAt: '2026-09-30T00:00:00Z',
        updatedAt: '2026-09-30T00:00:00Z',
      });
      backend.onRequest('agent.update', (params) => {
        persisted = (params as { changes: { isBackground: boolean } }).changes.isBackground;
        return { success: true, agent: row() };
      });
      backend.onRequest('agent.get', () => ({ agent: row() }));
      expect(
        await new LiveAgentsClient().setBackground({
          agentId: 'agent-mode',
          workspaceId: 'ws-mode',
          isBackground,
        }),
      ).toEqual({ success: true });
      expect(backend.requests[0]).toEqual({
        method: 'agent.update',
        params: {
          agentId: 'agent-mode',
          workspaceId: 'ws-mode',
          changes: { isBackground },
        },
      });
      const reloaded = await new LiveAgentsClient().get('agent-mode', 'ws-mode');
      expect(isBackgroundAgentSession(reloaded!)).toBe(isBackground);
      expect(reloaded?.isBackground).toBe(legacyTopLevel ? isBackground : undefined);
      expect(reloaded).toMatchObject({
        parentAgentId: 'parent',
        metadata: { isBackground, taskNoteId: 'task-note', createdByAgentId: 'parent' },
      });
    },
  );

  it('returns a background mode failure from the daemon', async () => {
    backend.onRequest('agent.update', () => {
      throw new Error('Forbidden mode change');
    });
    expect(
      await new LiveAgentsClient().setBackground({
        agentId: 'agent-mode',
        workspaceId: 'ws-mode',
        isBackground: true,
      }),
    ).toEqual({ success: false, error: 'Forbidden mode change' });
  });

  it('setNotificationsMuted forwards agent.update with the boolean notificationsMuted change (§5.5)', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const muted = await client.setNotificationsMuted({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      notificationsMuted: true,
    });
    expect(muted).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.update',
      params: {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        changes: { notificationsMuted: true },
      },
    });

    const unmuted = await client.setNotificationsMuted({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      notificationsMuted: false,
    });
    expect(unmuted).toEqual({ success: true });
    expect(backend.requests[1]?.params).toEqual({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      changes: { notificationsMuted: false },
    });
  });

  it('sendGoalCommand sends only the text with interpretCommands and reads the command result', async () => {
    backend.onRequest('agent.sendMessage', () => ({
      success: true,
      queued: false,
      command: { name: 'goal', action: 'set', goal: 'Ship it', noticeMessageId: 'notice-1' },
    }));
    const client = new LiveAgentsClient();

    expect(
      await client.sendGoalCommand({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        content: '/goal Ship it',
      }),
    ).toEqual({
      ok: true,
      command: { action: 'set', goal: 'Ship it', noticeMessageId: 'notice-1' },
    });
    expect(backend.requests).toEqual([
      {
        method: 'agent.sendMessage',
        params: {
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          content: '/goal Ship it',
          interpretCommands: true,
        },
      },
    ]);
  });

  it('sendGoalCommand reports an ordinary delivery as command: null', async () => {
    backend.onRequest('agent.sendMessage', () => ({
      success: true,
      queued: false,
      messageId: 'm',
    }));
    const client = new LiveAgentsClient();
    expect(
      await client.sendGoalCommand({ agentId: 'agent-1', workspaceId: 'ws-1', content: '/goal' }),
    ).toEqual({ ok: true, command: null });
  });

  it('sendGoalCommand classifies the documented -32602 refusals', async () => {
    backend.onRequest('agent.sendMessage', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'goal is too long (max 1000 characters)', {
          rpcCode: -32602,
          data: { code: 'goal-too-long', maxLength: 1000 },
        }),
      );
    });
    const client = new LiveAgentsClient();
    expect(
      await client.sendGoalCommand({ agentId: 'agent-1', workspaceId: 'ws-1', content: '/goal x' }),
    ).toEqual({ ok: false, error: { kind: 'tooLong' } });
  });

  it('normalizeAgent reads goal as a non-empty string, else unset', () => {
    const base = { id: 'agent-1', workspaceId: 'ws-1' };
    expect(normalizeAgent({ ...base, goal: 'Ship it' }).goal).toBe('Ship it');
    expect(normalizeAgent({ ...base }).goal).toBeUndefined();
    expect(normalizeAgent({ ...base, goal: null }).goal).toBeUndefined();
    expect(normalizeAgent({ ...base, goal: '' }).goal).toBeUndefined();
    expect(normalizeAgent({ ...base, goal: 42 }).goal).toBeUndefined();
  });

  it('normalizeAgent reads steerable as a boolean, else unset', () => {
    const base = { id: 'agent-1', workspaceId: 'ws-1' };
    expect(normalizeAgent({ ...base, steerable: true }).steerable).toBe(true);
    expect(normalizeAgent({ ...base, steerable: false }).steerable).toBe(false);
    expect(normalizeAgent({ ...base }).steerable).toBeUndefined();
    expect(normalizeAgent({ ...base, steerable: 'yes' }).steerable).toBeUndefined();
  });

  it('normalizeAgent reads goalSetBy only beside a goal', () => {
    const base = { id: 'agent-1', workspaceId: 'ws-1' };
    const setBy = { principalId: 'p-alice', displayName: 'Alice', login: null };
    expect(normalizeAgent({ ...base, goal: 'Ship it', goalSetBy: setBy }).goalSetBy).toEqual(setBy);
    expect(normalizeAgent({ ...base, goal: 'Ship it' }).goalSetBy).toBeUndefined();
    expect(normalizeAgent({ ...base, goalSetBy: setBy }).goalSetBy).toBeUndefined();
    expect(
      normalizeAgent({ ...base, goal: 'Ship it', goalSetBy: { displayName: 'x' } }).goalSetBy,
    ).toBeUndefined();
  });

  it('setGoal maps the agent-retired refusal by data.code', async () => {
    backend.onRequest('agent.setGoal', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'agent is retired', {
          rpcCode: -32602,
          data: { code: 'agent-retired' },
        }),
      );
    });
    expect(
      await new LiveAgentsClient().setGoal({ agentId: 'agent-1', workspaceId: 'ws-1', goal: 'x' }),
    ).toEqual({ ok: false, error: { kind: 'retired' } });
  });

  it('setGoal forwards agent.setGoal, including a null removal', async () => {
    const results = [
      { action: 'set', goal: 'Ship it', noticeMessageId: 'n-1' },
      { action: 'cleared', goal: null, noticeMessageId: 'n-2' },
    ];
    backend.onRequest('agent.setGoal', () => results.shift());
    const client = new LiveAgentsClient();

    expect(
      await client.setGoal({ agentId: 'agent-1', workspaceId: 'ws-1', goal: 'Ship it' }),
    ).toEqual({ ok: true, result: { action: 'set', goal: 'Ship it', noticeMessageId: 'n-1' } });
    expect(await client.setGoal({ agentId: 'agent-1', workspaceId: 'ws-1', goal: null })).toEqual({
      ok: true,
      result: { action: 'cleared', goal: null, noticeMessageId: 'n-2' },
    });
    expect(backend.requests.map((request) => request.params)).toEqual([
      { agentId: 'agent-1', workspaceId: 'ws-1', goal: 'Ship it' },
      { agentId: 'agent-1', workspaceId: 'ws-1', goal: null },
    ]);
  });

  it('setGoal folds a transport failure into a failed outcome', async () => {
    backend.onRequest('agent.setGoal', () => {
      throw new Error('socket closed');
    });
    const client = new LiveAgentsClient();
    expect(await client.setGoal({ agentId: 'agent-1', workspaceId: 'ws-1', goal: 'x' })).toEqual({
      ok: false,
      error: { kind: 'failed', message: 'socket closed' },
    });
  });

  it('setPinned forwards agent.update with the boolean pinned change (§5.5)', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(
      await client.setPinned({ agentId: 'agent-1', workspaceId: 'ws-1', pinned: true }),
    ).toEqual({ success: true });
    expect(
      await client.setPinned({ agentId: 'agent-1', workspaceId: 'ws-1', pinned: false }),
    ).toEqual({ success: true });
    expect(backend.requests.map((request) => request.method)).toEqual([
      'agent.update',
      'agent.update',
    ]);
    expect(backend.requests.map((request) => request.params)).toEqual([
      { agentId: 'agent-1', workspaceId: 'ws-1', changes: { pinned: true } },
      { agentId: 'agent-1', workspaceId: 'ws-1', changes: { pinned: false } },
    ]);
  });

  it('setPermissionPolicy forwards agent.update with the policy, including a null reset (§5.5)', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    for (const permissionPolicy of ['interactive', 'allow', null] as const) {
      expect(
        await client.setPermissionPolicy({
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          permissionPolicy,
        }),
      ).toEqual({ success: true });
    }
    expect(backend.requests.map((request) => request.params)).toEqual([
      { agentId: 'agent-1', workspaceId: 'ws-1', changes: { permissionPolicy: 'interactive' } },
      { agentId: 'agent-1', workspaceId: 'ws-1', changes: { permissionPolicy: 'allow' } },
      { agentId: 'agent-1', workspaceId: 'ws-1', changes: { permissionPolicy: null } },
    ]);
  });

  it('setPermissionPolicy folds a remote-agent rejection (-32602) into {success:false,error}', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'agent.update: permissionPolicy not supported', {
          rpcCode: -32602,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.setPermissionPolicy({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      permissionPolicy: 'interactive',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('permissionPolicy not supported');
  });

  it('setAutoApproveProposedWorkspaces forwards agent.update with the boolean (§5.5)', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    for (const autoApproveProposedWorkspaces of [true, false]) {
      expect(
        await client.setAutoApproveProposedWorkspaces({
          agentId: 'agent-1',
          workspaceId: 'ws-1',
          autoApproveProposedWorkspaces,
        }),
      ).toEqual({ success: true });
    }
    expect(backend.requests.map((request) => request.params)).toEqual([
      {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        changes: { autoApproveProposedWorkspaces: true },
      },
      {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        changes: { autoApproveProposedWorkspaces: false },
      },
    ]);
  });

  it('setPinned folds a daemon rejection (older daemon, -32602) into {success:false,error}', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'agent.update: unknown field `pinned`', {
          rpcCode: -32602,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.setPinned({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      pinned: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('unknown field `pinned`');
  });

  it('setNotificationsMuted folds a daemon rejection into {success:false,error} (no throw)', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'not found: agent session', { rpcCode: -32004 }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.setNotificationsMuted({
      agentId: 'agent-missing',
      workspaceId: 'ws-1',
      notificationsMuted: true,
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('not found: agent session');
  });

  it('setReasoningEffort folds a daemon rejection into {success:false,error} (no throw)', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload('BACKEND_ERROR', 'invalid params: unsupported reasoningEffort', {
          rpcCode: -32602,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.setReasoningEffort({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      reasoningEffort: 'ultra',
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain('unsupported reasoningEffort');
  });

  it.each(['implementor', null])(
    'welcome picker remembers only its specialist on agent.update: %s',
    async (specialist) => {
      backend.onRequest('agent.update', () => ({ success: true }));
      const client = new LiveAgentsClient();
      await expect(
        client.updateSpecialist({
          agentId: 'a',
          workspaceId: 'ws',
          specialist,
          rememberSpecialist: true,
        }),
      ).resolves.toEqual({ success: true });
      expect(backend.requests[0]).toEqual({
        method: 'agent.update',
        params: {
          agentId: 'a',
          workspaceId: 'ws',
          changes: { specialist, rememberSpecialist: true },
        },
      });
    },
  );

  it('retries welcome selection without memory only for the older-daemon unknown flag error', async () => {
    backend.onRequest('agent.update', (params) => {
      if ((params as { changes: Record<string, unknown> }).changes.rememberSpecialist) {
        throw new BackendError(
          buildErrorPayload(
            'INVALID_PARAMS',
            'agent.update: unknown field `rememberSpecialist` in `changes`',
            { rpcCode: -32602 },
          ),
        );
      }
      return { success: true };
    });
    const client = new LiveAgentsClient();
    await expect(
      client.updateSpecialist({
        agentId: 'a',
        workspaceId: 'ws',
        specialist: 'implementor',
        rememberSpecialist: true,
        model: 'gpt-5.4',
        systemPrompt: 'Implement the task.',
      }),
    ).resolves.toEqual({ success: true });
    expect(backend.requests).toEqual([
      {
        method: 'agent.update',
        params: {
          agentId: 'a',
          workspaceId: 'ws',
          changes: {
            specialist: 'implementor',
            rememberSpecialist: true,
            model: 'gpt-5.4',
            systemPrompt: 'Implement the task.',
          },
        },
      },
      {
        method: 'agent.update',
        params: {
          agentId: 'a',
          workspaceId: 'ws',
          changes: {
            specialist: 'implementor',
            model: 'gpt-5.4',
            systemPrompt: 'Implement the task.',
          },
        },
      },
    ]);
  });

  it('returns a failed compatibility retry without retrying a third time', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload(
          'INVALID_PARAMS',
          'agent.update: unknown field `rememberSpecialist` in `changes`',
          { rpcCode: -32602 },
        ),
      );
    });
    const result = await new LiveAgentsClient().updateSpecialist({
      agentId: 'a',
      workspaceId: 'ws',
      specialist: null,
      rememberSpecialist: true,
    });
    expect(result).toMatchObject({ success: false });
    expect(backend.requests).toHaveLength(2);
    expect(backend.requests[1]?.params).toEqual({
      agentId: 'a',
      workspaceId: 'ws',
      changes: { specialist: null },
    });
  });

  it.each([-32003, -32603])(
    'never retries welcome selection after RPC error %s',
    async (rpcCode) => {
      backend.onRequest('agent.update', () => {
        throw new BackendError(
          buildErrorPayload(
            'INTERNAL_ERROR',
            'agent.update: unknown field `rememberSpecialist` in `changes`',
            { rpcCode },
          ),
        );
      });
      const result = await new LiveAgentsClient().updateSpecialist({
        agentId: 'a',
        workspaceId: 'ws',
        specialist: null,
        rememberSpecialist: true,
      });
      expect(result).toMatchObject({ success: false });
      expect(backend.requests).toHaveLength(1);
    },
  );

  it('does not retry failed welcome selection for other invalid params', async () => {
    backend.onRequest('agent.update', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'unknown specialist: removed', { rpcCode: -32602 }),
      );
    });
    const client = new LiveAgentsClient();
    await expect(
      client.updateSpecialist({
        agentId: 'a',
        workspaceId: 'ws',
        specialist: 'removed',
        rememberSpecialist: true,
      }),
    ).resolves.toMatchObject({ success: false });
    expect(backend.requests).toHaveLength(1);
  });

  it('updateSpecialist forwards the resolved specialist fields through agent.update', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.updateSpecialist({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      specialist: 'spec-writer',
      model: 'grok4.6',
      systemPrompt: 'Coordinate the work.',
    });

    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.update',
      params: {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        changes: {
          specialist: 'spec-writer',
          model: 'grok4.6',
          systemPrompt: 'Coordinate the work.',
        },
      },
    });
  });

  it('updateSpecialist forwards null to clear the specialist and system prompt', async () => {
    backend.onRequest('agent.update', () => ({ success: true }));
    const client = new LiveAgentsClient();

    await client.updateSpecialist({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      specialist: null,
      systemPrompt: null,
    });

    expect(backend.requests[0]?.params).toEqual({
      agentId: 'agent-1',
      workspaceId: 'ws-1',
      changes: { specialist: null, systemPrompt: null },
    });
  });

  it('rename forwards agent.rename with §5.5 params and folds the ack into success', async () => {
    // PROTOCOL §5.5: agent.rename takes `{ agentId, name }` (name non-empty)
    // and returns `{ success: true, name }`; an applied rename emits
    // `agent:renamed`. The user-initiated seam never sends the optional
    // `skipIfExplicitlySet` guard — a user rename always wins — and the
    // seam's optional workspaceId argument stays off the wire.
    backend.onRequest('agent.rename', () => ({ success: true, name: 'New Name' }));
    const client = new LiveAgentsClient();

    expect(await client.rename('agent-1', 'New Name', 'ws-1')).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.rename',
      params: { agentId: 'agent-1', name: 'New Name', workspaceId: 'ws-1' },
    });
    expect(backend.requests[0]?.params).not.toHaveProperty('skipIfExplicitlySet');
    expect(backend.requests[0]?.params).toHaveProperty('workspaceId', 'ws-1');
  });

  it('rename forwards skipIfExplicitlySet: true when a caller opts into the §5.5 rename guard', async () => {
    // Automated renames (e.g. the chief first-message rename in
    // chat-send-service) pass options.skipIfExplicitlySet so the daemon
    // leaves an explicitly-named session untouched and acks
    // `{ success: true, name, skipped: true }`.
    backend.onRequest('agent.rename', () => ({ success: true, name: 'Derived Title' }));
    const client = new LiveAgentsClient();

    const result = await client.rename('agent-1', 'Derived Title', undefined, {
      skipIfExplicitlySet: true,
    });
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.rename',
      params: { agentId: 'agent-1', name: 'Derived Title', skipIfExplicitlySet: true },
    });
    expect(backend.requests[0]?.params).not.toHaveProperty('workspaceId');
  });

  it('rename surfaces a daemon rejection as a non-success MutationResult (no throw)', async () => {
    backend.onRequest('agent.rename', () => {
      throw new BackendError(
        buildErrorPayload('INVALID_PARAMS', 'name must be a non-empty string', {
          rpcCode: -32602,
        }),
      );
    });
    const client = new LiveAgentsClient();

    const result = await client.rename('agent-1', '');
    expect(result.success).toBe(false);
    expect(result.error).toContain('name must be a non-empty string');
  });

  it('delete forwards agent.delete with §5.5 params and folds the idempotent BE body into success', async () => {
    // PROTOCOL §5.5: agent.delete takes `{ agentId }` (workspaceId optional, the
    // daemon resolves it) and returns `{ success: true }` — idempotently, even
    // when the agent is already gone. The seam forwards only `{ agentId }`.
    backend.onRequest('agent.delete', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.delete('agent-1')).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.delete',
      params: { agentId: 'agent-1' },
    });
  });

  it('delete surfaces a transport failure as a non-success MutationResult (no throw)', async () => {
    backend.onRequest('agent.delete', () => {
      throw new Error('delete boom');
    });
    const client = new LiveAgentsClient();

    const result = await client.delete('agent-1');
    expect(result.success).toBe(false);
    expect(result.error).toContain('delete boom');
  });

  it("delete forwards undoDelayMs and surfaces the daemon's { scheduled, deleteAt } (§5.5 delete grace window)", async () => {
    backend.onRequest('agent.delete', () => ({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    }));
    const client = new LiveAgentsClient();

    expect(await client.delete('agent-1', 'ws-1', { undoDelayMs: 15_000 })).toEqual({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.delete',
      params: { agentId: 'agent-1', undoDelayMs: 15_000, workspaceId: 'ws-1' },
    });
  });

  it('delete keeps the pre-grace-window wire shape byte-identical when undoDelayMs is 0', async () => {
    backend.onRequest('agent.delete', () => ({ success: true }));
    const client = new LiveAgentsClient();

    expect(await client.delete('agent-1', 'ws-1', { undoDelayMs: 0 })).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.delete',
      params: { agentId: 'agent-1', workspaceId: 'ws-1' },
    });
  });

  it('cancelDelete forwards agent.cancelDelete and surfaces the race-safe { cancelled } outcomes', async () => {
    const outcomes = [{ cancelled: true }, { cancelled: false }];
    backend.onRequest('agent.cancelDelete', () => outcomes.shift()!);
    const client = new LiveAgentsClient();

    expect(await client.cancelDelete('agent-1')).toEqual({ success: true, cancelled: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.cancelDelete',
      params: { agentId: 'agent-1' },
    });
    // Already committed / never scheduled — non-error, cancelled: false
    expect(await client.cancelDelete('agent-1')).toEqual({ success: true, cancelled: false });
  });

  it('cancelDelete maps a transport error to a failed MutationResult without throwing', async () => {
    backend.onRequest('agent.cancelDelete', () => {
      throw new Error('daemon offline');
    });
    const client = new LiveAgentsClient();

    const result = await client.cancelDelete('agent-1');
    expect(result.success).toBe(false);
    expect(result.error).toContain('daemon offline');
  });

  it('maps a daemon error to a failed MutationResult without throwing', async () => {
    // Use a fresh agentId so the module-level workspace cache is guaranteed to
    // miss; the resolver call resolves successfully, then agent.sendMessage
    // rejects and the failure is folded into a MutationResult (not thrown).
    backend.onRequest('agent.get', () => ({ agent: { id: 'agent-err', workspaceId: 'ws-1' } }));
    backend.onRequest('agent.sendMessage', () => {
      throw new Error('agent busy');
    });
    const client = new LiveAgentsClient();

    expect(await client.send('agent-err', 'x')).toEqual({ success: false, error: 'agent busy' });
  });
});

describe('LiveAgentsClient reads thread daemon activity flags (PROTOCOL §5.5)', () => {
  let backend: MockBackendHandle;
  beforeEach(() => {
    backend = installMockBackend();
  });
  afterEach(() => {
    resetMockBackend();
  });

  it('list reads the permission policy pair and drops non-contract shapes', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'override',
          workspaceId: 'ws-1',
          name: 'A',
          status: 'active',
          permissionPolicy: 'interactive',
          effectivePermissionPolicy: 'interactive',
        },
        {
          id: 'default',
          workspaceId: 'ws-1',
          name: 'B',
          status: 'active',
          permissionPolicy: null,
          effectivePermissionPolicy: 'allow',
        },
        { id: 'remote', workspaceId: 'ws-1', name: 'C', status: 'active', permissionPolicy: null },
        { id: 'older', workspaceId: 'ws-1', name: 'D', status: 'active' },
        {
          id: 'malformed',
          workspaceId: 'ws-1',
          name: 'E',
          status: 'active',
          permissionPolicy: 7,
          effectivePermissionPolicy: false,
        },
      ],
    }));
    const client = new LiveAgentsClient();

    const agents = await client.list('ws-1');
    expect(
      agents.map((agent) => [agent.permissionPolicy, agent.effectivePermissionPolicy]),
    ).toEqual([
      ['interactive', 'interactive'],
      [null, 'allow'],
      [null, undefined],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  it('list reads autoApproveProposedWorkspaces and drops non-boolean shapes', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'on',
          workspaceId: 'ws-1',
          name: 'A',
          status: 'active',
          autoApproveProposedWorkspaces: true,
        },
        {
          id: 'off',
          workspaceId: 'ws-1',
          name: 'B',
          status: 'active',
          autoApproveProposedWorkspaces: false,
        },
        { id: 'older', workspaceId: 'ws-1', name: 'C', status: 'active' },
        {
          id: 'bad',
          workspaceId: 'ws-1',
          name: 'D',
          status: 'active',
          autoApproveProposedWorkspaces: 'yes',
        },
      ],
    }));
    const client = new LiveAgentsClient();
    const agents = await client.list('ws-1');
    expect(agents.map((agent) => agent.autoApproveProposedWorkspaces)).toEqual([
      true,
      false,
      undefined,
      undefined,
    ]);
  });

  it('list carries isResponding/isWaitingOnTool/isWaitingForOtherAgents verbatim', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-1',
          workspaceId: 'ws-1',
          name: 'A1',
          status: 'active',
          isResponding: true,
          isWaitingOnTool: true,
          isWaitingForOtherAgents: false,
          waitingForAgentIds: [],
        },
      ],
    }));
    const client = new LiveAgentsClient();

    const [agent] = await client.list('ws-1');
    expect(agent).toMatchObject({
      isResponding: true,
      isWaitingOnTool: true,
      isWaitingForOtherAgents: false,
      waitingForAgentIds: [],
    });
  });

  it('get carries the daemon activity flags verbatim', async () => {
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-1',
        workspaceId: 'ws-1',
        name: 'A1',
        status: 'idle',
        isResponding: false,
        isWaitingOnTool: false,
        isWaitingForOtherAgents: true,
        waitingForAgentIds: ['agent-child-1', 'agent-child-2'],
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent).toMatchObject({
      isResponding: false,
      isWaitingOnTool: false,
      isWaitingForOtherAgents: true,
      waitingForAgentIds: ['agent-child-1', 'agent-child-2'],
    });
  });

  it('list sends retiredOnly only when true — omitted when unset or false (§5.5 soft retire)', async () => {
    backend.onRequest('agent.list', () => ({ agents: [], retiredCount: 0 }));
    const client = new LiveAgentsClient();

    await client.list('ws-1');
    expect(backend.requests[0]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1' },
    });

    await client.list('ws-1', { retiredOnly: true });
    expect(backend.requests[1]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1', retiredOnly: true },
    });

    // The daemon treats absent and `false` identically, so an explicit
    // `retiredOnly: false` stays off the wire and the default read carries
    // no flags for every non-retired caller.
    await client.list('ws-1', { retiredOnly: false });
    expect(backend.requests[2]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1' },
    });
  });

  it('listWithMeta surfaces retiredCount and defaults it to 0 when absent (§5.5 soft retire)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [{ id: 'agent-active', workspaceId: 'ws-1', name: 'Active', status: 'active' }],
      retiredCount: 3,
    }));
    const client = new LiveAgentsClient();

    const { agents, retiredCount } = await client.listWithMeta('ws-1');
    expect(backend.requests[0]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1' },
    });
    expect(agents).toHaveLength(1);
    expect(agents[0].retiredAt).toBeUndefined();
    expect(retiredCount).toBe(3);

    backend.onRequest('agent.list', () => ({ agents: [] }));
    const fallback = await client.listWithMeta('ws-1');
    expect(fallback.retiredCount).toBe(0);
  });

  it('list sends scope only when it names a bin — "all" and absent stay off the wire (§5.5 row scope)', async () => {
    backend.onRequest('agent.list', () => ({ agents: [], retiredCount: 0 }));
    const client = new LiveAgentsClient();

    await client.list('ws-1', { scope: 'topLevel' });
    expect(backend.requests[0]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1', scope: 'topLevel' },
    });

    await client.list('ws-1', { scope: 'delegated' });
    expect(backend.requests[1].params).toEqual({ workspaceId: 'ws-1', scope: 'delegated' });

    await client.list('ws-1', { scope: 'background' });
    expect(backend.requests[2].params).toEqual({ workspaceId: 'ws-1', scope: 'background' });

    // `all` IS the default read, so it carries no flag.
    await client.list('ws-1', { scope: 'all' });
    expect(backend.requests[3].params).toEqual({ workspaceId: 'ws-1' });
  });

  it('listWithMeta surfaces scopeCounts verbatim and leaves it absent for an older daemon (§5.5 row scope)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 5, background: 1 },
    }));
    const client = new LiveAgentsClient();

    const served = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect(served.scopeCounts).toEqual({ topLevel: 2, delegated: 5, background: 1 });

    // Old daemon: no `scopeCounts` key at all — the field must be ABSENT (not
    // zeroed) so the hydration saga can tell the two daemons apart.
    backend.onRequest('agent.list', () => ({ agents: [], retiredCount: 0 }));
    const legacy = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect('scopeCounts' in legacy).toBe(false);

    // A malformed triple is not healed into zeros either.
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: '5' },
    }));
    const malformed = await client.listWithMeta('ws-1');
    expect(malformed.scopeCounts).toBeUndefined();
  });

  it('list sends parentAgentId alongside scope delegated only when supplied (§5.5 by-parent read)', async () => {
    backend.onRequest('agent.list', () => ({ agents: [], retiredCount: 0 }));
    const client = new LiveAgentsClient();

    await client.list('ws-1', { scope: 'delegated', parentAgentId: 'agent-parent' });
    expect(backend.requests[0]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1', scope: 'delegated', parentAgentId: 'agent-parent' },
    });

    await client.list('ws-1', { scope: 'delegated' });
    expect(backend.requests[1].params).toEqual({ workspaceId: 'ws-1', scope: 'delegated' });
  });

  it('listWithMeta surfaces delegatedCounts verbatim and leaves it absent for an older daemon (§5.5)', async () => {
    const delegatedCounts = {
      running: 2,
      byParent: {
        'agent-parent-a': { total: 3, running: 2 },
        'agent-parent-b': { total: 1, running: 0 },
      },
    };
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 4, background: 0 },
      delegatedCounts,
    }));
    const client = new LiveAgentsClient();

    const served = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect(served.delegatedCounts).toEqual(delegatedCounts);

    // The empty workspace shape `{ running: 0, byParent: {} }` is a served value, not absence.
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 0, delegated: 0, background: 0 },
      delegatedCounts: { running: 0, byParent: {} },
    }));
    const empty = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect(empty.delegatedCounts).toEqual({ running: 0, byParent: {} });

    // Old daemon (serves `scopeCounts` but predates `delegatedCounts`): the
    // field must be ABSENT (not zeroed) so the store records `null`.
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 4, background: 0 },
    }));
    const legacy = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect('delegatedCounts' in legacy).toBe(false);

    // Malformed shapes are not healed: a missing `byParent`, a non-numeric
    // `running`, or a malformed parent entry all read as absent.
    for (const malformed of [
      { running: 1 },
      { running: '1', byParent: {} },
      { running: 1, byParent: [] },
      { running: 1, byParent: { 'agent-parent-a': { total: '3', running: 1 } } },
      { running: 1, byParent: { 'agent-parent-a': { total: 3 } } },
    ]) {
      backend.onRequest('agent.list', () => ({
        agents: [],
        retiredCount: 0,
        delegatedCounts: malformed,
      }));
      const served = await client.listWithMeta('ws-1');
      expect(served.delegatedCounts).toBeUndefined();
    }
  });

  it('list sends orphanedOnly alongside scope delegated only when true (§5.5 orphan-only read)', async () => {
    backend.onRequest('agent.list', () => ({ agents: [], retiredCount: 0 }));
    const client = new LiveAgentsClient();

    await client.list('ws-1', { scope: 'delegated', orphanedOnly: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.list',
      params: { workspaceId: 'ws-1', scope: 'delegated', orphanedOnly: true },
    });

    // `false` and absent are the same whole-bin read — the flag stays off the wire.
    await client.list('ws-1', { scope: 'delegated', orphanedOnly: false });
    expect(backend.requests[1].params).toEqual({ workspaceId: 'ws-1', scope: 'delegated' });
  });

  it('listWithMeta carries delegatedCounts.orphaned verbatim and leaves it absent for a daemon predating it (§5.5)', async () => {
    const client = new LiveAgentsClient();
    const withOrphans = {
      running: 2,
      byParent: { 'agent-parent-a': { total: 3, running: 2 } },
      orphaned: { total: 1, running: 0 },
    };
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-orphan',
          workspaceId: 'ws-1',
          name: 'Orphan',
          status: 'idle',
          parentAgentId: 'agent-gone',
        },
      ],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 4, background: 0 },
      delegatedCounts: withOrphans,
    }));
    const served = await client.listWithMeta('ws-1', { scope: 'delegated', orphanedOnly: true });
    expect(served.delegatedCounts).toEqual(withOrphans);
    expect(served.agents.map((a) => [a.id, a.parentAgentId])).toEqual([
      ['agent-orphan', 'agent-gone'],
    ]);

    // The empty pair is a served value (no orphans), not absence.
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 4, background: 0 },
      delegatedCounts: { running: 0, byParent: {}, orphaned: { total: 0, running: 0 } },
    }));
    const none = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect(none.delegatedCounts?.orphaned).toEqual({ total: 0, running: 0 });

    // A daemon serving `delegatedCounts` but predating `orphaned`: the key
    // must be ABSENT (never zeroed) so the store gates the orphan-only read off.
    backend.onRequest('agent.list', () => ({
      agents: [],
      retiredCount: 0,
      scopeCounts: { topLevel: 2, delegated: 4, background: 0 },
      delegatedCounts: { running: 0, byParent: {} },
    }));
    const legacy = await client.listWithMeta('ws-1', { scope: 'topLevel' });
    expect(legacy.delegatedCounts).toEqual({ running: 0, byParent: {} });
    expect('orphaned' in (legacy.delegatedCounts ?? {})).toBe(false);

    // A malformed `orphaned` is not healed: the whole field reads as absent.
    for (const malformed of [
      { running: 0, byParent: {}, orphaned: { total: 1 } },
      { running: 0, byParent: {}, orphaned: { total: '1', running: 0 } },
      { running: 0, byParent: {}, orphaned: null },
    ]) {
      backend.onRequest('agent.list', () => ({
        agents: [],
        retiredCount: 0,
        delegatedCounts: malformed,
      }));
      const bad = await client.listWithMeta('ws-1', { scope: 'topLevel' });
      expect(bad.delegatedCounts).toBeUndefined();
    }
  });

  it('list carries retiredAt verbatim on the retired-only read (§5.5 soft retire)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-retired',
          workspaceId: 'ws-1',
          name: 'Old timer',
          status: 'idle',
          retiredAt: '2026-08-20T00:00:00.000Z',
        },
      ],
      retiredCount: 1,
    }));
    const client = new LiveAgentsClient();

    const agents = await client.list('ws-1', { retiredOnly: true });
    expect(agents[0]).toMatchObject({ id: 'agent-retired', retiredAt: '2026-08-20T00:00:00.000Z' });
  });

  it('list carries the wire parentAgentId on delegated rows and leaves it absent on top-level ones (§5.5 row scope)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-child',
          workspaceId: 'ws-1',
          name: 'Child',
          status: 'idle',
          parentAgentId: 'agent-parent',
        },
        { id: 'agent-parent', workspaceId: 'ws-1', name: 'Parent', status: 'idle' },
      ],
      retiredCount: 0,
    }));
    const client = new LiveAgentsClient();

    const agents = await client.list('ws-1', { scope: 'delegated' });
    expect(agents[0]).toMatchObject({ id: 'agent-child', parentAgentId: 'agent-parent' });
    expect(agents[1].parentAgentId).toBeUndefined();
  });

  it.each([false, true])(
    'retire forwards the direct contract (already retired: %s)',
    async (alreadyRetired) => {
      const response = {
        success: true,
        retiredAt: '2026-09-28T08:00:00Z',
        ...(alreadyRetired ? { alreadyRetired: true } : {}),
      };
      backend.onRequest('agent.retire', () => response);
      expect(await new LiveAgentsClient().retire('agent-1', 'ws-1')).toEqual(response);
      expect(backend.requests).toEqual([
        {
          method: 'agent.retire',
          params: { agentId: 'agent-1', workspaceId: 'ws-1' },
        },
      ]);
    },
  );

  it('retire preserves errors and omits an absent workspace id without sending a message', async () => {
    backend.onRequest('agent.retire', () => {
      throw new BackendError(buildErrorPayload(-32003, 'Forbidden'));
    });
    expect(await new LiveAgentsClient().retire('agent-1')).toEqual({
      success: false,
      error: expect.stringContaining('Forbidden'),
    });
    expect(backend.requests).toEqual([{ method: 'agent.retire', params: { agentId: 'agent-1' } }]);
  });

  it.each([undefined, 0, 1, true, '1'])(
    'requires explicit retirement capability %s',
    async (capability) => {
      backend.onRequest('client.hello', () => ({
        server: { capabilities: { agentRetire: capability } },
      }));
      const client = new LiveAgentsClient();
      expect(await Promise.all([client.supportsRetirement(), client.supportsRetirement()])).toEqual(
        [capability === 1, capability === 1],
      );
      expect(backend.requests).toEqual([{ method: 'client.hello', params: {} }]);
    },
  );

  it('does not share a pending capability probe with a replacement connection', async () => {
    let resolveOld!: (value: unknown) => void;
    backend.onRequest(
      'client.hello',
      () =>
        new Promise((done) => {
          resolveOld = done;
        }),
    );
    const client = new LiveAgentsClient();
    const old = client.supportsRetirement(1);
    backend.onRequest('client.hello', () => ({ server: { capabilities: {} } }));
    expect(await client.supportsRetirement(2)).toBe(false);
    resolveOld({ server: { capabilities: { agentRetire: 1 } } });
    expect(await old).toBe(true);
    expect(backend.requests).toEqual([
      { method: 'client.hello', params: {} },
      { method: 'client.hello', params: {} },
    ]);
  });

  it('does not retain support across a failed hello or a changed daemon', async () => {
    const client = new LiveAgentsClient();
    backend.onRequest('client.hello', () => {
      throw new Error('offline');
    });
    expect(await client.supportsRetirement()).toBe(false);
    backend.onRequest('client.hello', () => ({ server: { capabilities: { agentRetire: 1 } } }));
    expect(await client.supportsRetirement()).toBe(true);
    backend.onRequest('client.hello', () => ({ server: { capabilities: {} } }));
    expect(await client.supportsRetirement()).toBe(false);
  });

  it('restore forwards agent.restore and folds success/error into a MutationResult (§5.5)', async () => {
    backend.onRequest('agent.restore', () => ({ success: true }));
    const client = new LiveAgentsClient();

    const result = await client.restore('agent-retired', 'ws-1');
    expect(result).toEqual({ success: true });
    expect(backend.requests[0]).toEqual({
      method: 'agent.restore',
      params: { agentId: 'agent-retired', workspaceId: 'ws-1' },
    });

    resetMockBackend();
    backend = installMockBackend();
    backend.onRequest('agent.restore', () => {
      throw new BackendError(buildErrorPayload(-32602, 'agent not retired'));
    });
    const failure = await new LiveAgentsClient().restore('agent-retired');
    expect(failure.success).toBe(false);
    expect(failure.error).toMatch(/not retired/);
    expect(backend.requests[0]).toEqual({
      method: 'agent.restore',
      params: { agentId: 'agent-retired' },
    });
  });

  it('list and get preserve the AgentLite specialist metadata and model verbatim', async () => {
    const coordinator = {
      id: 'agent-coordinator',
      workspaceId: 'ws-1',
      name: 'Coordinator',
      status: 'idle',
      model: 'grok4.6',
      metadata: { specialist: 'spec-writer' },
    };
    backend.onRequest('agent.list', () => ({ agents: [coordinator] }));
    backend.onRequest('agent.get', () => ({ agent: coordinator }));
    const client = new LiveAgentsClient();

    const [listed] = await client.list('ws-1');
    const fetched = await client.get('agent-coordinator');

    expect(listed).toMatchObject({ model: 'grok4.6', metadata: { specialist: 'spec-writer' } });
    expect(fetched).toMatchObject({ model: 'grok4.6', metadata: { specialist: 'spec-writer' } });
  });

  it('does not synthesize activity flags the daemon omits (no healing)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: { id: 'agent-1', workspaceId: 'ws-1', name: 'A1', status: 'completed' },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.isResponding).toBeUndefined();
    expect(agent?.isWaitingOnTool).toBeUndefined();
    expect(agent?.isWaitingForOtherAgents).toBeUndefined();
    expect(agent?.waitingForAgentIds).toBeUndefined();
  });

  it('list carries lastMessageRole + lastUserMessage verbatim (§5.5 additive freshness fields)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-1',
          workspaceId: 'ws-1',
          name: 'A1',
          status: 'idle',
          lastUserMessage: 'newest user line\nsecond line',
          lastMessageRole: 'user',
        },
      ],
    }));
    const client = new LiveAgentsClient();

    const [agent] = await client.list('ws-1');
    expect(agent).toMatchObject({
      lastUserMessage: 'newest user line\nsecond line',
      lastMessageRole: 'user',
    });
  });

  it('does not synthesize lastMessageRole when the daemon omits it (older daemon)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: { id: 'agent-1', workspaceId: 'ws-1', name: 'A1', status: 'idle' },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.lastMessageRole).toBeUndefined();
  });

  it('carries lastMessageId verbatim and derives hasUnread when the marker lags (monorepo#1597)', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-1',
          workspaceId: 'ws-1',
          name: 'A1',
          status: 'idle',
          lastMessageRole: 'assistant',
          lastMessageId: 'm-9',
          metadata: { lastSeenMessageId: 'm-5' },
        },
      ],
    }));
    const client = new LiveAgentsClient();

    const [agent] = await client.list('ws-1');
    expect(agent).toMatchObject({ lastMessageId: 'm-9', hasUnread: true });
  });

  it('derives hasUnread: false when the seen marker converges (agent:updated re-ingest)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-1',
        workspaceId: 'ws-1',
        name: 'A1',
        status: 'idle',
        lastMessageRole: 'assistant',
        lastMessageId: 'm-9',
        metadata: { lastSeenMessageId: 'm-9' },
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.hasUnread).toBe(false);
  });

  it('derives hasUnread: true when the seen marker is absent (never marked seen)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-1',
        workspaceId: 'ws-1',
        name: 'A1',
        status: 'idle',
        lastMessageRole: 'assistant',
        lastMessageId: 'm-1',
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.hasUnread).toBe(true);
  });

  it('derives hasUnread: false for a background agent despite an unseen assistant message', async () => {
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-bg',
          workspaceId: 'ws-1',
          name: 'BG',
          status: 'idle',
          isBackground: true,
          lastMessageRole: 'assistant',
          lastMessageId: 'm-9',
          metadata: { lastSeenMessageId: 'm-5' },
        },
        {
          id: 'agent-meta-bg',
          workspaceId: 'ws-1',
          name: 'MetaBG',
          status: 'idle',
          lastMessageRole: 'assistant',
          lastMessageId: 'm-9',
          metadata: { lastSeenMessageId: 'm-5', isBackground: true },
        },
      ],
    }));
    const client = new LiveAgentsClient();

    const agents = await client.list('ws-1');
    expect(agents.map((a) => a.hasUnread)).toEqual([false, false]);
  });

  it('derives hasUnread: false for a delegated child agent (metadata.createdByAgentId)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-child',
        workspaceId: 'ws-1',
        name: 'Child',
        status: 'idle',
        lastMessageRole: 'assistant',
        lastMessageId: 'm-9',
        metadata: { lastSeenMessageId: 'm-5', createdByAgentId: 'agent-parent' },
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-child');
    expect(agent?.hasUnread).toBe(false);
  });

  it('carries notificationsMuted verbatim and derives hasUnread: false for a muted agent', async () => {
    // §5.5 AgentLite serves `notificationsMuted` always (like `isBackground`);
    // the mute suppresses the per-agent unread dot even with an unseen
    // assistant message.
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-muted',
        workspaceId: 'ws-1',
        name: 'Muted',
        status: 'idle',
        notificationsMuted: true,
        lastMessageRole: 'assistant',
        lastMessageId: 'm-9',
        metadata: { lastSeenMessageId: 'm-5' },
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-muted');
    expect(agent).toMatchObject({ notificationsMuted: true, hasUnread: false });
  });

  it('derives hasUnread: false when the daemon omits lastMessageId (older daemon)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-1',
        workspaceId: 'ws-1',
        name: 'A1',
        status: 'idle',
        lastMessageRole: 'assistant',
      },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.lastMessageId).toBeUndefined();
    expect(agent?.hasUnread).toBe(false);
  });

  it('list and get carry session-advertised effortLevels verbatim (§5.5 additive field)', async () => {
    // The daemon serves the levels its `thought_level` discovery captured at
    // the most recent session open (claude-code case) — pass-through, no
    // healing/transforms.
    const effortLevels = ['low', 'medium', 'high', 'max'];
    backend.onRequest('agent.list', () => ({
      agents: [
        {
          id: 'agent-1',
          workspaceId: 'ws-1',
          name: 'A1',
          status: 'idle',
          model: 'claude-code:opus',
          effortLevels,
        },
      ],
    }));
    backend.onRequest('agent.get', () => ({
      agent: {
        id: 'agent-1',
        workspaceId: 'ws-1',
        name: 'A1',
        status: 'idle',
        model: 'claude-code:opus',
        effortLevels,
      },
    }));
    const client = new LiveAgentsClient();

    const [listed] = await client.list('ws-1');
    expect(listed.effortLevels).toEqual(effortLevels);

    const fetched = await client.get('agent-1');
    expect(fetched?.effortLevels).toEqual(effortLevels);
  });

  it('does not synthesize effortLevels when the daemon omits them (no thought_level support)', async () => {
    backend.onRequest('agent.get', () => ({
      agent: { id: 'agent-1', workspaceId: 'ws-1', name: 'A1', status: 'idle' },
    }));
    const client = new LiveAgentsClient();

    const agent = await client.get('agent-1');
    expect(agent?.effortLevels).toBeUndefined();
  });

  // ---- §5.5 agent.getConversation pagination -----------------------------

  it('getConversation defaults to a five-message first page', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [{ id: 'm1' }],
      truncated: true,
      totalMessages: 3,
      nextToken: 'tok-2',
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1');

    expect(backend.requests[0]).toEqual({
      method: 'agent.getConversation',
      params: { agentId: 'agent-1', limit: 5, projection: 'slim' },
    });
    expect(page.nextToken).toBe('tok-2');
    expect(page.truncated).toBe(true);
    expect(page.totalMessages).toBe(3);
    expect(page.messages).toHaveLength(1);
  });

  it('getConversation forwards nextToken as the pagination cursor', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [],
      truncated: false,
      totalMessages: 3,
      nextToken: null,
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1', 100, 'tok-2');

    expect(backend.requests[0]).toEqual({
      method: 'agent.getConversation',
      params: { agentId: 'agent-1', limit: 100, nextToken: 'tok-2', projection: 'slim' },
    });
    expect(page.nextToken).toBeNull();
  });

  it('getConversation normalizes a missing nextToken to null', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [],
      truncated: false,
      totalMessages: 0,
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1');
    expect(page.nextToken).toBeNull();
  });

  it('getConversation forwards aroundMessageId (§5.5 seek) and surfaces prevToken', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [{ id: 'msg-target' }],
      truncated: true,
      totalMessages: 900,
      nextToken: 'older-tok',
      prevToken: 'newer-tok',
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1', 50, undefined, 'msg-target');

    expect(backend.requests[0]).toEqual({
      method: 'agent.getConversation',
      params: {
        agentId: 'agent-1',
        limit: 50,
        aroundMessageId: 'msg-target',
        projection: 'slim',
      },
    });
    expect(page.nextToken).toBe('older-tok');
    expect(page.prevToken).toBe('newer-tok');
    expect(page.messages).toHaveLength(1);
  });

  it('getConversation normalizes a missing prevToken to null (legacy backward pages)', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [],
      truncated: false,
      totalMessages: 0,
      nextToken: null,
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1');
    expect(page.prevToken).toBeNull();
  });

  it('getConversation forwards aroundIndex (§5.5 ordinal seek) and surfaces both cursors', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [{ id: 'msg-500' }],
      truncated: true,
      totalMessages: 2000,
      nextToken: 'older-tok',
      prevToken: 'newer-tok',
    }));
    const client = new LiveAgentsClient();

    const page = await client.getConversation('agent-1', 200, undefined, undefined, 500);

    expect(backend.requests[0]).toEqual({
      method: 'agent.getConversation',
      params: { agentId: 'agent-1', limit: 200, aroundIndex: 500, projection: 'slim' },
    });
    expect(page.nextToken).toBe('older-tok');
    expect(page.prevToken).toBe('newer-tok');
  });

  it('getConversation omits the aroundIndex key entirely when undefined', async () => {
    backend.onRequest('agent.getConversation', () => ({
      messages: [],
      truncated: false,
      totalMessages: 0,
      nextToken: null,
    }));
    const client = new LiveAgentsClient();

    await client.getConversation('agent-1');
    expect(backend.requests[0].params).not.toHaveProperty('aroundIndex');
  });

  it('retries an explicit oversized conversation response with progressively smaller limits', async () => {
    let attempts = 0;
    backend.onRequest('agent.getConversation', () => {
      attempts += 1;
      if (attempts < 3) {
        throw new BackendError(
          buildErrorPayload(
            'OVERSIZED_RESPONSE',
            `response for agent.getConversation exceeds maximum outbound frame size: ${attempts === 1 ? 62_571_863 : 47_361_902} bytes > 41943040 bytes`,
          ),
        );
      }
      return { messages: [{ id: 'm-fit' }], truncated: true, totalMessages: 420 };
    });
    const client = new LiveAgentsClient();
    await expect(client.getConversation('agent-1', 200)).resolves.toMatchObject({
      messages: [{ id: 'm-fit' }],
    });
    expect(backend.requests.map((request) => request.params.limit)).toEqual([200, 100, 50]);
  });

  it('does not retry unrelated or lookalike daemon failures', async () => {
    backend.onRequest('agent.getConversation', () => {
      throw new BackendError(buildErrorPayload('INTERNAL_ERROR', 'ordinary failure'));
    });
    const client = new LiveAgentsClient();
    await expect(client.getConversation('agent-1')).rejects.toThrow('ordinary failure');
    expect(backend.requests).toHaveLength(1);
  });

  it('stops reducing the frame-safe page size at one', async () => {
    backend.onRequest('agent.getConversation', () => {
      throw new BackendError(
        buildErrorPayload(
          'OVERSIZED_RESPONSE',
          'response for agent.getConversation exceeds maximum outbound frame size: 62571863 bytes > 41943040 bytes',
        ),
      );
    });
    const client = new LiveAgentsClient();
    await expect(client.getConversation('agent-1', 4, 'older')).rejects.toThrow(
      'exceeds maximum outbound frame size',
    );
    expect(backend.requests.map((request) => request.params.limit)).toEqual([4, 2, 1]);
  });

  // ---- §5.5 agent.getMessageBlock (slim-projection hydration counterpart) --

  it('getMessageBlock forwards agentId/messageId/blockId and returns the full block', async () => {
    // PROTOCOL §5.5 `agent.getMessageBlock`: { block } — the full, unprojected body (no
    // *Truncated/*Bytes flags on the returned block).
    backend.onRequest('agent.getMessageBlock', () => ({
      block: {
        type: 'tool_result',
        id: 'msg-1:3',
        tool_use_id: 'call-9',
        output: 'x'.repeat(5000),
      },
    }));
    const client = new LiveAgentsClient();

    const block = await client.getMessageBlock('agent-1', 'msg-1', 'msg-1:3');
    expect(backend.requests[0]).toEqual({
      method: 'agent.getMessageBlock',
      params: { agentId: 'agent-1', messageId: 'msg-1', blockId: 'msg-1:3' },
    });
    expect(block.type).toBe('tool_result');
    expect(block.id).toBe('msg-1:3');
    expect(block.output).toHaveLength(5000);
  });

  it('getMessageBlock rejects on a missing block envelope', async () => {
    backend.onRequest('agent.getMessageBlock', () => ({}));
    const client = new LiveAgentsClient();
    await expect(client.getMessageBlock('agent-1', 'msg-1', 'msg-1:0')).rejects.toThrow(
      'returned no block',
    );
  });

  it.each([
    ['an array', []],
    ['an empty object', {}],
    ['an object with an unknown type', { type: 'bogus', id: 'msg-1:0' }],
    ['a string', 'tool_result'],
  ])('getMessageBlock rejects a malformed block envelope (%s)', async (_label, badBlock) => {
    // Malformed { block } values must reject, never get cached and merged
    // into message content as a ContentBlock.
    backend.onRequest('agent.getMessageBlock', () => ({ block: badBlock }));
    const client = new LiveAgentsClient();
    await expect(client.getMessageBlock('agent-1', 'msg-1', 'msg-1:0')).rejects.toThrow(
      'returned no block',
    );
  });

  it('getMessageBlockPage returns the capped page fields (§5.5 messageBlockPages: 1)', async () => {
    backend.onRequest('agent.getMessageBlock', () => ({
      block: { type: 'tool_result', id: 'msg-1:3', tool_use_id: 'call-9', output: 'head' },
      truncated: true,
      field: 'output',
      encoding: 'text',
      totalBytes: 3_200_000,
      nextOffset: 479_900,
    }));
    const client = new LiveAgentsClient();

    const page = await client.getMessageBlockPage('agent-1', 'msg-1', 'msg-1:3', 'ws-1');
    expect(backend.requests[0]).toEqual({
      method: 'agent.getMessageBlock',
      params: { agentId: 'agent-1', messageId: 'msg-1', blockId: 'msg-1:3', workspaceId: 'ws-1' },
    });
    expect(page).toEqual({
      block: { type: 'tool_result', id: 'msg-1:3', tool_use_id: 'call-9', output: 'head' },
      truncated: true,
      field: 'output',
      encoding: 'text',
      totalBytes: 3_200_000,
      nextOffset: 479_900,
    });
  });

  it('getMessageBlockPage sends offset for a later page', async () => {
    backend.onRequest('agent.getMessageBlock', () => ({
      block: { type: 'text', id: 'msg-1:0', text: 'tail' },
      truncated: true,
      field: 'text',
      encoding: 'text',
      totalBytes: 600_000,
      nextOffset: null,
    }));
    const client = new LiveAgentsClient();

    await client.getMessageBlockPage('agent-1', 'msg-1', 'msg-1:0', undefined, 479_990);
    expect(backend.requests[0]).toEqual({
      method: 'agent.getMessageBlock',
      params: { agentId: 'agent-1', messageId: 'msg-1', blockId: 'msg-1:0', offset: 479_990 },
    });
  });

  it('getMessageBlockPage reads absent or malformed page fields as a whole block', async () => {
    backend.onRequest('agent.getMessageBlock', () => ({
      block: { type: 'text', id: 'msg-1:0', text: 'hi' },
      truncated: 'yes',
      encoding: 'base64',
      totalBytes: -1,
    }));
    const client = new LiveAgentsClient();

    await expect(client.getMessageBlockPage('agent-1', 'msg-1', 'msg-1:0')).resolves.toEqual({
      block: { type: 'text', id: 'msg-1:0', text: 'hi' },
      truncated: false,
      field: null,
      encoding: null,
      totalBytes: null,
      nextOffset: null,
    });
  });

  it('getMessageBlockPage rejects on a missing block envelope', async () => {
    backend.onRequest('agent.getMessageBlock', () => ({ truncated: true }));
    const client = new LiveAgentsClient();
    await expect(client.getMessageBlockPage('agent-1', 'msg-1', 'msg-1:0')).rejects.toThrow(
      'returned no block',
    );
  });

  it('getMessageBlock and getMessageBlockPage accept standalone resource blocks', async () => {
    const resourceBlock = {
      type: 'resource',
      id: 'msg-1:4',
      resource: {
        uri: 'intent://question/tar-0123456789ab',
        mimeType: 'application/vnd.intent.question+json',
        text: '{"attachmentId":"tar-0123456789ab","header":"Next"}',
      },
    };
    backend.onRequest('agent.getMessageBlock', () => ({
      block: resourceBlock,
      truncated: false,
      field: null,
      encoding: null,
      totalBytes: null,
      nextOffset: null,
    }));
    const client = new LiveAgentsClient();

    await expect(client.getMessageBlock('agent-1', 'msg-1', 'msg-1:4', 'ws-1')).resolves.toEqual(
      resourceBlock,
    );
    await expect(
      client.getMessageBlockPage('agent-1', 'msg-1', 'msg-1:4', 'ws-1'),
    ).resolves.toEqual({
      block: resourceBlock,
      truncated: false,
      field: null,
      encoding: null,
      totalBytes: null,
      nextOffset: null,
    });
  });

  it('getMessageBlock propagates daemon -32602 rejections (unknown ids)', async () => {
    backend.onRequest('agent.getMessageBlock', () => {
      throw new BackendError(buildErrorPayload('INVALID_PARAMS', 'unknown block id: msg-1:99'));
    });
    const client = new LiveAgentsClient();
    await expect(client.getMessageBlock('agent-1', 'msg-1', 'msg-1:99')).rejects.toThrow(
      'unknown block id',
    );
  });

  describe('listUserMessages', () => {
    // PROTOCOL §5.5: `agent.listUserMessages` returns every user-role
    // message as lightweight index items, oldest→newest, unpaged —
    // `{ agentId, items: [{ id, preview, createdAt, metadata? }], total }`.
    it('forwards agent.listUserMessages with agentId only and returns the typed index', async () => {
      backend.onRequest('agent.listUserMessages', () => ({
        agentId: 'agent-1',
        items: [
          { id: 'msg-1', preview: 'first question', createdAt: '2026-08-01T00:00:00Z' },
          {
            id: 'msg-2',
            preview: '[WORKSPACE EVENTS] automated wake',
            createdAt: '2026-08-02T00:00:00Z',
            metadata: { source: 'system' },
          },
        ],
        total: 2,
      }));
      const client = new LiveAgentsClient();

      const result = await client.listUserMessages('agent-1');
      // `previewChars` must be absent when the caller omitted it so the
      // daemon default (300) applies.
      expect(backend.requests[0]).toEqual({
        method: 'agent.listUserMessages',
        params: { agentId: 'agent-1' },
      });
      expect(result).toEqual({
        ok: true,
        items: [
          { id: 'msg-1', preview: 'first question', createdAt: '2026-08-01T00:00:00Z' },
          {
            id: 'msg-2',
            preview: '[WORKSPACE EVENTS] automated wake',
            createdAt: '2026-08-02T00:00:00Z',
            // metadata passes through verbatim (automated-row filtering
            // stays client-side).
            metadata: { source: 'system' },
          },
        ],
        total: 2,
      });
      // metadata must be ABSENT (not defaulted) on items that omit it.
      if (!result.ok) throw new Error('expected ok result');
      expect('metadata' in result.items[0]).toBe(false);
    });

    it('forwards previewChars when supplied', async () => {
      backend.onRequest('agent.listUserMessages', () => ({
        agentId: 'agent-1',
        items: [],
        total: 0,
      }));
      const client = new LiveAgentsClient();

      const result = await client.listUserMessages('agent-1', 120);
      expect(backend.requests[0]).toEqual({
        method: 'agent.listUserMessages',
        params: { agentId: 'agent-1', previewChars: 120 },
      });
      expect(result).toEqual({ ok: true, items: [], total: 0 });
    });

    it('forwards paging params and surfaces nextToken (string or null)', async () => {
      backend.onRequest('agent.listUserMessages', (params) => ({
        agentId: 'agent-1',
        items: [{ id: 'msg-9', preview: 'newest', createdAt: '2026-08-09T00:00:00Z' }],
        total: 1,
        nextToken: (params as { nextToken?: string }).nextToken ? null : 'um1:9',
      }));
      const client = new LiveAgentsClient();

      const first = await client.listUserMessages('agent-1', 80, 'ws-1', { limit: 50 });
      expect(backend.requests[0]).toEqual({
        method: 'agent.listUserMessages',
        params: { agentId: 'agent-1', workspaceId: 'ws-1', previewChars: 80, limit: 50 },
      });
      expect(first).toMatchObject({ ok: true, total: 1, nextToken: 'um1:9' });

      const older = await client.listUserMessages('agent-1', 80, 'ws-1', {
        limit: 50,
        nextToken: 'um1:9',
      });
      expect(backend.requests[1].params).toEqual({
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        previewChars: 80,
        limit: 50,
        nextToken: 'um1:9',
      });
      expect(older).toMatchObject({ ok: true, nextToken: null });
    });

    it('omits nextToken when the daemon predates paging', async () => {
      backend.onRequest('agent.listUserMessages', () => ({
        agentId: 'agent-1',
        items: [],
        total: 0,
      }));
      const client = new LiveAgentsClient();

      const result = await client.listUserMessages('agent-1', undefined, undefined, { limit: 5 });
      expect(result).toEqual({ ok: true, items: [], total: 0 });
    });

    it('marks an old daemon lacking the method as unsupported (no throw)', async () => {
      // -32601 = Method not found: the daemon lacks `agent.listUserMessages`. The
      // typed failure lets the navigator degrade to tail-only items.
      backend.onRequest('agent.listUserMessages', () => {
        throw new BackendError(
          buildErrorPayload('BACKEND_ERROR', 'Method not found', { rpcCode: -32601 }),
        );
      });
      const client = new LiveAgentsClient();

      const result = await client.listUserMessages('agent-old');
      expect(result).toEqual({ ok: false, unsupported: true, error: 'Method not found' });
    });

    it('folds other daemon failures into ok:false without the unsupported flag', async () => {
      // e.g. the §5.5 not-found scope guard (-32602, unknown agentId) or a
      // transport failure — typed, ignorable, but NOT an old-daemon marker.
      backend.onRequest('agent.listUserMessages', () => {
        throw new BackendError(
          buildErrorPayload('INVALID_PARAMS', 'not found: agent session agent-ghost', {
            rpcCode: -32602,
            data: { code: 'not-found' },
          }),
        );
      });
      const client = new LiveAgentsClient();

      const result = await client.listUserMessages('agent-ghost');
      expect(result).toEqual({
        ok: false,
        unsupported: false,
        error: 'not found: agent session agent-ghost',
      });
    });
  });

  describe('retry', () => {
    it('calls agent.retry with correct params and returns ok:true on success', async () => {
      backend.onRequest('agent.retry', (params) => {
        expect(params).toEqual({
          agentId: 'agent-retry-1',
          workspaceId: 'ws-retry-1',
        });
        return { ok: true, redriven: true };
      });
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-retry-1', 'ws-retry-1');
      expect(result).toEqual({ ok: true, redriven: true });
      expect(backend.requests).toHaveLength(1);
      expect(backend.requests[0].method).toBe('agent.retry');
    });

    it('surfaces redriven:false when the daemon had nothing to redrive', async () => {
      backend.onRequest('agent.retry', () => ({ ok: true, redriven: false }));
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-empty-queue', 'ws-1');
      expect(result).toEqual({ ok: true, redriven: false });
    });

    it('leaves redriven undefined when the daemon omits it (older daemon)', async () => {
      backend.onRequest('agent.retry', () => ({ ok: true }));
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-old-daemon', 'ws-1');
      expect(result).toEqual({ ok: true, redriven: undefined });
    });

    it('surfaces the redriven head entry\u2019s turnId (monorepo#1057)', async () => {
      // §5.5: turnId is present only with redriven:true — the requeued
      // entry's PRESERVED turn-correlation id (same id the original
      // send/enqueue RPC returned), peeked before the drain pops it.
      backend.onRequest('agent.retry', () => ({
        ok: true,
        redriven: true,
        turnId: 'turn-original',
      }));
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-retry-1', 'ws-retry-1');
      expect(result).toEqual({ ok: true, redriven: true, turnId: 'turn-original' });
    });

    it('returns ok:false with error message when backend returns ok:false', async () => {
      backend.onRequest('agent.retry', () => ({
        ok: false,
        error: 'Agent not in error status',
      }));
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-not-error', 'ws-1');
      expect(result).toEqual({ ok: false, error: 'Agent not in error status' });
    });

    it('returns ok:false with error message on transport error without throwing', async () => {
      backend.onRequest('agent.retry', () => {
        throw new Error('Transport failure');
      });
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-fail', 'ws-1');
      expect(result).toEqual({ ok: false, error: 'Transport failure' });
      expect(result).not.toHaveProperty('notFound');
    });

    it('classifies the daemon not-found rejection as notFound:true (#2806)', async () => {
      // PROTOCOL §5.5: a deleted agent rejects with -32602 and the structured
      // discriminator `data.code: "not-found"` (monorepo#1320). The client
      // must preserve that classification instead of collapsing it into a
      // generic { ok: false } so the failure toast can dismiss itself.
      backend.onRequest('agent.retry', () => {
        throw new BackendError(
          buildErrorPayload('INVALID_PARAMS', 'Agent agent-gone not found', {
            rpcCode: -32602,
            data: { code: 'not-found' },
          }),
        );
      });
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-gone', 'ws-1');
      expect(result).toEqual({
        ok: false,
        notFound: true,
        error: 'Agent agent-gone not found',
      });
    });

    it('classifies the legacy not-found shape (rpcCode + message, no data.code) as notFound:true', async () => {
      // Older daemons / lossy re-wrapping lose the structured data.code; the
      // classifier's rpcCode + message fallback must still mark notFound.
      backend.onRequest('agent.retry', () => {
        throw new BackendError(
          buildErrorPayload('INVALID_PARAMS', 'Agent agent-old not found', {
            rpcCode: -32602,
          }),
        );
      });
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-old', 'ws-1');
      expect(result).toEqual({
        ok: false,
        notFound: true,
        error: 'Agent agent-old not found',
      });
    });

    it('does not mark lookalike -32602 errors without a not-found signal as notFound', async () => {
      backend.onRequest('agent.retry', () => {
        throw new BackendError(
          buildErrorPayload('INVALID_PARAMS', 'workspaceId is required', {
            rpcCode: -32602,
          }),
        );
      });
      const client = new LiveAgentsClient();

      const result = await client.retry('agent-1', 'ws-1');
      expect(result).toEqual({ ok: false, error: 'workspaceId is required' });
      expect(result).not.toHaveProperty('notFound');
    });
  });

  describe('stopReason normalization', () => {
    it('normalizes agent.get payload with stopReason field', async () => {
      backend.onRequest('agent.get', () => ({
        agent: {
          id: 'agent-123',
          workspaceId: 'ws-1',
          name: 'error-agent',
          status: 'error',
          stopReason: 'Agent spawn failed after 3 retries',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
      }));
      const client = new LiveAgentsClient();

      const session = await client.get('agent-123');

      expect(session).not.toBeNull();
      expect(session?.id).toBe('agent-123');
      expect(session?.status).toBe('error');
      expect(session?.stopReason).toBe('Agent spawn failed after 3 retries');
    });

    it('normalizes agent.list payload with stopReason field', async () => {
      backend.onRequest('agent.list', () => ({
        agents: [
          {
            id: 'agent-1',
            workspaceId: 'ws-1',
            name: 'completed-agent',
            status: 'completed',
            stopReason: 'end_turn',
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
          {
            id: 'agent-2',
            workspaceId: 'ws-1',
            name: 'error-agent',
            status: 'error',
            stopReason: 'timeout',
            createdAt: '2024-01-01T00:00:00.000Z',
            updatedAt: '2024-01-01T00:00:00.000Z',
          },
        ],
      }));
      const client = new LiveAgentsClient();

      const sessions = await client.list('ws-1');

      expect(sessions).toHaveLength(2);
      expect(sessions[0].stopReason).toBe('end_turn');
      expect(sessions[1].stopReason).toBe('timeout');
    });

    it('normalizes agent.get payload without stopReason field', async () => {
      backend.onRequest('agent.get', () => ({
        agent: {
          id: 'agent-456',
          workspaceId: 'ws-1',
          name: 'pending-agent',
          status: 'pending',
          createdAt: '2024-01-01T00:00:00.000Z',
          updatedAt: '2024-01-01T00:00:00.000Z',
        },
      }));
      const client = new LiveAgentsClient();

      const session = await client.get('agent-456');

      expect(session).not.toBeNull();
      expect(session?.id).toBe('agent-456');
      expect(session?.status).toBe('pending');
      // stopReason should be undefined when not present in the payload
      expect(session?.stopReason).toBeUndefined();
    });
  });
});

// ---- Typed per-workspace agent channel (PROTOCOL §6.9, monorepo#1697) ------
// `subscribe` registers ONE `agent.subscribe` per workspace id — a bare
// `{ workspaceId }` frame, the params shape that routes to the collection
// channel rather than the deprecated `eventTypes` service alias (§6.9) — the
// sole data path; there is no legacy `agent.list` refetch. The channel
// carries `AgentLite` entities; `agent:deleted` (the soft-hide-then-commit
// deletion flow's convergence signal) arrives as a `removedIds` delta.
// Snapshots/deltas reconcile per channel and merge; workspace add/delete
// re-reconciles the channel set, each channel emitting independently.
describe('LiveAgentsClient.subscribe typed per-workspace agent channel (PROTOCOL §6.9)', () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  let backend: MockBackendHandle;

  const requestsFor = (method: string) =>
    backend.requests.filter((r) => r.method === method).map((r) => r.params);

  // §6.9-shaped wire entity as carried by the agent channel: the `AgentLite`
  // projection (camelCase serde, `workspaceId` always present, no `rev`).
  const wireAgent = (id: string, workspaceId: string, name: string, status = 'idle') => ({
    id,
    workspaceId,
    name,
    status,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  const pushSnapshot = (subscriptionId: string, seq: number, snapshot: unknown[]) =>
    backend.pushSubscriptionPush({ subscriptionId, kind: 'snapshot', seq, snapshot });
  const pushDelta = (
    subscriptionId: string,
    seq: number,
    delta: { added?: unknown[]; updated?: unknown[]; removedIds?: string[] },
  ) => backend.pushSubscriptionPush({ subscriptionId, kind: 'delta', seq, delta });

  // Mutable daemon fixture the mock serves: the workspace set driving the
  // dynamic channel-per-id scope.
  let workspaceIds: string[] = [];
  let chanSeq = 0;

  beforeEach(() => {
    backend = installMockBackend();
    chanSeq = 0;
    workspaceIds = ['ws-1', 'ws-2'];
    backend.onRequest('workspace.list', () => ({
      workspaces: workspaceIds.map((id) => ({ id })),
    }));
    backend.onRequest('agent.subscribe', () => {
      chanSeq += 1;
      return { subscriptionId: `chan-${chanSeq}` };
    });
    backend.onRequest('agent.unsubscribe', () => ({ success: true }));
  });

  afterEach(() => {
    resetMockBackend();
  });

  it('registers one agent.subscribe per workspace with bare { workspaceId } params', async () => {
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(() => {});

    await vi.waitFor(() => {
      expect(requestsFor('agent.subscribe')).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
      ]);
    });
    // The bare frame is what routes to the §6.9 collection channel — an
    // `eventTypes`-bearing frame would fall through to the deprecated alias.
    for (const params of requestsFor('agent.subscribe')) {
      expect(params).not.toHaveProperty('eventTypes');
    }
    unsubscribe();
  });

  it('each channel emits independently, merging into the cross-workspace collection', async () => {
    const handler = vi.fn();
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();

    // chan-1 (ws-1) confirms: emits immediately with just its agents.
    pushSnapshot('chan-1', 0, [wireAgent('agent-a', 'ws-1', 'A')]);
    const afterFirst = handler.mock.calls.at(-1)?.[0] as Array<Record<string, unknown>>;
    expect(afterFirst.map((a) => a.id)).toEqual(['agent-a']);

    // chan-2 (ws-2) confirms: merged cross-workspace collection.
    pushSnapshot('chan-2', 0, [wireAgent('agent-b', 'ws-2', 'B')]);
    const merged = handler.mock.calls.at(-1)?.[0] as Array<Record<string, unknown>>;
    expect(merged.map((a) => a.id).sort()).toEqual(['agent-a', 'agent-b']);
    expect(merged.find((a) => a.id === 'agent-a')).toMatchObject({
      workspaceId: 'ws-1',
      status: 'idle',
    });

    // A lifecycle-driven `updated` delta reconciles the projection.
    pushDelta('chan-2', 1, { updated: [wireAgent('agent-b', 'ws-2', 'B', 'active')] });
    const afterDelta = handler.mock.calls.at(-1)?.[0] as Array<Record<string, unknown>>;
    expect(afterDelta.find((a) => a.id === 'agent-b')).toMatchObject({ status: 'active' });
    unsubscribe();
  });

  it('primes the agentWorkspaceIndex from push entities exactly like the list/get paths', async () => {
    backend.onRequest('agent.sendMessage', () => ({ success: true }));
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(() => {});
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();

    // Snapshot and delta entities flow through normalizeAgent, so the cache
    // holds their workspaceIds without any list()/get() having run.
    pushSnapshot('chan-1', 0, [wireAgent('agent-prime-snap', 'ws-1', 'S')]);
    pushSnapshot('chan-2', 0, []);
    pushDelta('chan-2', 1, { added: [wireAgent('agent-prime-delta', 'ws-2', 'D')] });

    expect(await client.send('agent-prime-snap', 'hi')).toEqual({ success: true });
    expect(await client.send('agent-prime-delta', 'ho')).toEqual({ success: true });
    // No agent.get fallback fired — the workspaceId came from the primed cache.
    expect(requestsFor('agent.get')).toEqual([]);
    expect(requestsFor('agent.sendMessage')).toEqual([
      expect.objectContaining({ agentId: 'agent-prime-snap', workspaceId: 'ws-1' }),
      expect.objectContaining({ agentId: 'agent-prime-delta', workspaceId: 'ws-2' }),
    ]);
    unsubscribe();
  });

  // Deletion-flow convergence (soft-hide-then-commit, agent-mutation-saga):
  // after the committed `agent.delete` succeeds the daemon emits
  // `agent:deleted`, which the typed channel delivers as a `removedIds` delta
  // — the hidden session reconciles away directly.
  it('converges the deletion flow: agent.delete then an agent:deleted removedIds delta drops the session', async () => {
    backend.onRequest('agent.delete', () => ({ success: true }));
    const handler = vi.fn();
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();
    pushSnapshot('chan-1', 0, [
      wireAgent('agent-del-1', 'ws-1', 'Doomed'),
      wireAgent('agent-keep-1', 'ws-1', 'Kept'),
    ]);
    pushSnapshot('chan-2', 0, []);

    // The commit path fires the real wire delete (§5.5)…
    expect(await client.delete('agent-del-1')).toEqual({ success: true });
    expect(requestsFor('agent.delete')).toEqual([{ agentId: 'agent-del-1' }]);

    // …and the daemon's agent:deleted arrives as a typed removedIds delta.
    pushDelta('chan-1', 1, { removedIds: ['agent-del-1'] });
    const afterDelete = handler.mock.calls.at(-1)?.[0] as Array<{ id: string }>;
    expect(afterDelete.map((a) => a.id)).toEqual(['agent-keep-1']);
    unsubscribe();
  });

  it('a created workspace registers a new channel and merges its snapshot', async () => {
    workspaceIds = ['ws-1'];
    const handler = vi.fn();
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() =>
      expect(requestsFor('agent.subscribe')).toEqual([{ workspaceId: 'ws-1' }]),
    );
    await flush();
    pushSnapshot('chan-1', 0, [wireAgent('agent-a', 'ws-1', 'A')]);

    workspaceIds = ['ws-1', 'ws-2'];
    backend.pushEvent({ type: 'workspace:created' });
    await vi.waitFor(() => {
      expect(requestsFor('agent.subscribe')).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
      ]);
    });
    await flush();

    pushSnapshot('chan-2', 0, [wireAgent('agent-b', 'ws-2', 'B')]);
    const merged = handler.mock.calls.at(-1)?.[0] as Array<{ id: string }>;
    expect(merged.map((a) => a.id).sort()).toEqual(['agent-a', 'agent-b']);
    unsubscribe();
  });

  it('a deleted workspace unsubscribes its channel and evicts its agents', async () => {
    const handler = vi.fn();
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();
    pushSnapshot('chan-1', 0, [wireAgent('agent-a', 'ws-1', 'A')]);
    pushSnapshot('chan-2', 0, [wireAgent('agent-b', 'ws-2', 'B')]);

    workspaceIds = ['ws-1'];
    backend.pushEvent({ type: 'workspace:deleted' });
    await vi.waitFor(() => {
      expect(requestsFor('events.unsubscribe')).toEqual([
        { subscriptionId: 'chan-2', workspaceId: 'ws-2' },
      ]);
    });
    const evicted = handler.mock.calls.at(-1)?.[0] as Array<{ id: string }>;
    expect(evicted.map((a) => a.id)).toEqual(['agent-a']);
    unsubscribe();
  });

  it('retries a failed channel registration with backoff until it succeeds', async () => {
    vi.useFakeTimers();
    try {
      let ws2Attempts = 0;
      backend.onRequest('agent.subscribe', (params) => {
        const wsId = (params as { workspaceId?: string })?.workspaceId;
        if (wsId === 'ws-2') {
          ws2Attempts += 1;
          if (ws2Attempts < 2) throw new Error('boom');
        }
        chanSeq += 1;
        return { subscriptionId: `chan-${chanSeq}` };
      });
      const handler = vi.fn();
      const client = new LiveAgentsClient();
      const unsubscribe = client.subscribe(handler);
      await vi.advanceTimersByTimeAsync(0);
      // Both channels are attempted once; ws-2's attempt failed.
      expect(requestsFor('agent.subscribe')).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
      ]);
      expect(ws2Attempts).toBe(1);

      // Retry fires after the backoff delay and succeeds.
      await vi.advanceTimersByTimeAsync(1000);
      expect(ws2Attempts).toBe(2);
      expect(requestsFor('agent.subscribe')).toHaveLength(3);
      unsubscribe();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnect re-enumerates workspaces and re-registers only the surviving channels', async () => {
    const handler = vi.fn();
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(handler);
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();
    pushSnapshot('chan-1', 0, [wireAgent('agent-a', 'ws-1', 'A')]);
    pushSnapshot('chan-2', 0, [wireAgent('agent-b', 'ws-2', 'B')]);

    // ws-2 disappeared during the outage. The reconnect handler re-registers
    // both surviving channel states synchronously (ws-1 → chan-3, ws-2 →
    // chan-4); the id source's reconnect refresh then re-enumerates and
    // reconciles ws-2 away — its dead channel is unsubscribed.
    workspaceIds = ['ws-1'];
    backend.triggerReconnect();
    await vi.waitFor(() => {
      expect(requestsFor('agent.subscribe').slice(2)).toEqual([
        { workspaceId: 'ws-1' },
        { workspaceId: 'ws-2' },
      ]);
      expect(requestsFor('events.unsubscribe')).toEqual([
        { subscriptionId: 'chan-4', workspaceId: 'ws-2' },
      ]);
    });

    // The surviving ws-1 channel's recovery snapshot re-populates with only
    // ws-1's agents.
    pushSnapshot('chan-3', 0, [wireAgent('agent-a', 'ws-1', 'A')]);
    await flush();
    const recovered = handler.mock.calls.at(-1)?.[0] as Array<{ id: string }>;
    expect(recovered.map((a) => a.id)).toEqual(['agent-a']);
    unsubscribe();
  });

  it('unsubscribes every workspace channel on dispose', async () => {
    const client = new LiveAgentsClient();
    const unsubscribe = client.subscribe(() => {});
    await vi.waitFor(() => expect(requestsFor('agent.subscribe')).toHaveLength(2));
    await flush();

    unsubscribe();
    expect(requestsFor('events.unsubscribe')).toEqual([
      { subscriptionId: 'chan-1', workspaceId: 'ws-1' },
      { subscriptionId: 'chan-2', workspaceId: 'ws-2' },
    ]);
  });
});

describe('explicit agent resource origin', () => {
  afterEach(() => resetMockBackend());
  it('routes cold agent actions and permission replies without a resource-only lookup', async () => {
    const backend = installMockBackend();
    for (const method of [
      'agent.sendMessage',
      'agent.queueMessage',
      'agent.editQueuedMessage',
      'agent.removeQueuedMessage',
      'agent.stop',
      'agent.respondPermission',
      'agent.cancelDelete',
    ]) {
      backend.onRequest(method, () => ({ success: true, resolved: true, cancelled: true }));
    }
    const client = new LiveAgentsClient();
    expect((await client.send('cold-agent', 'hello', 'workspace-a')).success).toBe(true);
    await client.queue('cold-agent', 'later', { workspaceId: 'workspace-a' });
    await client.editQueued('cold-agent', 'queued-1', 'edited', true, 'workspace-a');
    await client.removeQueued('cold-agent', 'queued-1', 'workspace-a');
    await client.stop('cold-agent', 'workspace-a');
    expect(
      await client.respondPermission('permission-1', { outcome: 'cancelled' }, 'workspace-a'),
    ).toEqual({ success: true, resolved: true });
    await client.cancelDelete('cold-agent', 'workspace-a');
    expect(backend.requests.map((r) => r.method)).toEqual([
      'agent.sendMessage',
      'agent.queueMessage',
      'agent.editQueuedMessage',
      'agent.removeQueuedMessage',
      'agent.stop',
      'agent.respondPermission',
      'agent.cancelDelete',
    ]);
    for (const request of backend.requests)
      expect(request.params).toMatchObject({ workspaceId: 'workspace-a' });
    expect(backend.requests[1].params).toEqual({
      agentId: 'cold-agent',
      content: 'later',
      workspaceId: 'workspace-a',
    });
    expect(backend.requests[2].params).toEqual({
      agentId: 'cold-agent',
      messageId: 'queued-1',
      content: 'edited',
      editing: true,
      workspaceId: 'workspace-a',
    });
    expect(backend.requests[5].params).toEqual({
      requestId: 'permission-1',
      outcome: { outcome: 'cancelled' },
      workspaceId: 'workspace-a',
    });
  });
});

describe('node agent wire compatibility', () => {
  afterEach(() => resetMockBackend());
  it.each([undefined, 'ws-node-wire'])(
    'preserves remote and legacy projections with get origin %s',
    async (workspaceId) => {
      const backend = installMockBackend();
      const remote = {
        id: 'agent-node-wire',
        workspaceId: 'ws-node-wire',
        status: 'halted',
        placement: {
          target: 'remote',
          checkout: 'isolated',
          os: 'linux',
          nodeId: 'node-build',
          exclusive: true,
        },
        nodeId: 'node-build',
        leaseId: 'lease-build',
        nodeState: 'offline',
        effectiveIsolation: 'isolated',
        nodePath: '/node/checkout',
        checkpoint: {
          id: 'checkpoint-wire',
          assignmentEpoch: '1',
          captureRevision: '10',
          capturedAt: '2026-09-28T09:00:00Z',
          committedAt: '2026-09-28T09:00:01Z',
        },
      };
      const legacy = { id: 'agent-local-wire', workspaceId: 'ws-node-wire', status: 'idle' };
      backend.onRequest('agent.list', () => ({ agents: [remote, legacy] }));
      backend.onRequest('agent.get', () => ({ agent: remote }));
      const client = new LiveAgentsClient();
      const rows = await client.list('ws-node-wire', { scope: 'topLevel' });
      const detail = await client.get('agent-node-wire', workspaceId);
      expect(backend.requests).toEqual([
        { method: 'agent.list', params: { workspaceId: 'ws-node-wire', scope: 'topLevel' } },
        {
          method: 'agent.get',
          params: { agentId: 'agent-node-wire', ...(workspaceId ? { workspaceId } : {}) },
        },
      ]);
      expect(rows[0]).toMatchObject(remote);
      expect(rows[1]).toMatchObject(legacy);
      expect(rows[1]).not.toHaveProperty('placement');
      expect(detail).toMatchObject(remote);
    },
  );
});

describe('resume cost (PROTOCOL methods/agents.md "Resume cost")', () => {
  let backend: MockBackendHandle;
  beforeEach(() => {
    backend = installMockBackend();
  });
  afterEach(() => {
    resetMockBackend();
  });

  it('reads contextUsage and compactable from an agent row', () => {
    const usage = {
      used: 250_000,
      size: 1_000_000,
      updatedAt: '2026-12-06T10:00:00Z',
      cacheExpiresAt: '2026-12-06T11:00:00Z',
      cacheLifetimeMs: 3_600_000,
    };
    const session = normalizeAgent({
      id: 'agent-1',
      workspaceId: 'ws-1',
      contextUsage: usage,
      compactable: true,
    });
    expect(session.contextUsage).toEqual(usage);
    expect(session.compactable).toBe(true);
  });

  it('leaves both fields absent on an older row', () => {
    const session = normalizeAgent({ id: 'agent-1', workspaceId: 'ws-1', compactable: false });
    expect(session.contextUsage).toBeUndefined();
    expect(session.compactable).toBeUndefined();
  });

  it('sends agent.handOff with only the fields it has', async () => {
    const result = {
      agentId: 'agent-new',
      agentName: 'Backend Dev 2',
      retired: true,
      transferred: { prMonitors: 1, watches: 0, taskNoteId: 'task-1' },
    };
    backend.onRequest('agent.handOff', () => result);
    const outcome = await new LiveAgentsClient().handOff({
      workspaceId: 'ws-1',
      fromAgentId: 'agent-old',
      message: 'Kickoff',
      model: 'gpt-5.5',
      placement: { target: 'remote', nodeId: 'node-1' },
      idempotencyKey: 'handoff-key-1',
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.handOff',
      params: {
        fromAgentId: 'agent-old',
        workspaceId: 'ws-1',
        message: 'Kickoff',
        model: 'gpt-5.5',
        placement: { target: 'remote', nodeId: 'node-1' },
        idempotencyKey: 'handoff-key-1',
      },
    });
    expect(outcome).toEqual({ ok: true, result });
  });

  it("carries the draft's attachments and notes on the successor's first message", async () => {
    backend.onRequest('agent.handOff', () => ({
      agentId: 'agent-new',
      agentName: 'New',
      retired: true,
      transferred: { prMonitors: 0, watches: 0 },
    }));
    const imageBlocks = [{ type: 'image' as const, attachmentId: 'img-1', mimeType: 'image/png' }];
    const fileBlocks = [{ type: 'file' as const, attachmentId: 'file-1', fileName: 'log.txt' }];
    await new LiveAgentsClient().handOff({
      workspaceId: 'ws-1',
      fromAgentId: 'agent-old',
      message: 'Kickoff',
      imageBlocks,
      fileBlocks,
      noteIds: ['note-1'],
    });
    expect(backend.requests[0]).toEqual({
      method: 'agent.handOff',
      params: {
        fromAgentId: 'agent-old',
        workspaceId: 'ws-1',
        message: 'Kickoff',
        imageBlocks,
        fileBlocks,
        noteIds: ['note-1'],
      },
    });
  });

  it('folds a daemon error into a failed outcome', async () => {
    backend.onRequest('agent.handOff', () => {
      throw new BackendError(
        buildErrorPayload('REJECTED', 'agent is retired', { rpcCode: -32602 }),
      );
    });
    expect(
      await new LiveAgentsClient().handOff({
        workspaceId: 'ws-1',
        fromAgentId: 'agent-old',
        message: 'Kickoff',
      }),
    ).toEqual({ ok: false, error: 'agent is retired' });
  });

  it('sends standalone agent.compact without thenMessage', async () => {
    backend.onRequest('agent.compact', () => ({ success: true, compactionId: 'cmp-1' }));
    const outcome = await new LiveAgentsClient().compact('agent-1', 'ws-1');
    expect(outcome).toEqual({ ok: true, compactionId: 'cmp-1' });
    expect(backend.requests[0]).toEqual({
      method: 'agent.compact',
      params: { agentId: 'agent-1', workspaceId: 'ws-1' },
    });
  });

  it('flags agent_busy errors as busy failures on compact', async () => {
    backend.onRequest('agent.compact', () => {
      throw new BackendError(
        buildErrorPayload('REJECTED', 'agent is busy', {
          rpcCode: -32602,
          data: { code: 'agent_busy' },
        }),
      );
    });
    const outcome = await new LiveAgentsClient().compact('agent-1', 'ws-1');
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.busy).toBe(true);
  });
});
