import {
  NativeReviewPreparedViewSchema,
  type NativeReviewSession,
} from '$shared/types/native-review-operation';
import nativeFixture from '$shared/types/__fixtures__/native-review-v1.json';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CreateWorkspaceRequest, UpdateWorkspaceRequest } from '$shared/types';

// FAKE transport only: the backend bridge is mocked so no request ever reaches
// the user's real daemon. Each test asserts the JSON-RPC method + params the
// client emits and how it folds success / error into a MutationResult.
vi.mock('./backend-transport', async () =>
  (await import('../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    captureBackendRepositoryRoute: vi.fn(),
    captureBackendRepositorySelection: vi.fn(),
    prepareBackendNativeReview: vi.fn(),
    backendSubscribe: vi.fn(() => Promise.resolve({ subscriptionId: 'sub-1' })),
    backendUnsubscribe: vi.fn(() => Promise.resolve()),
    onBackendNotification: vi.fn(() => () => {}),
  }),
);

// `$lib/client` resolves to the REAL LiveWorkspacesClient (over the fake
// transport above) so the on-demand detail helper's reads hit the same
// single-flight seam as `open` / `get`.
vi.mock('$lib/client', async () => {
  const { LiveWorkspacesClient } = await import('./live-workspaces-client');
  return { appClient: { workspaces: new LiveWorkspacesClient() } };
});

import {
  backendRequest,
  captureBackendRepositoryRoute,
  captureBackendRepositorySelection,
  prepareBackendNativeReview,
} from './backend-transport';
import { parseProtocolVersion } from '$shared/protocol-version';
import { store } from '$store/renderer/store';
import repositoryFixture from '$shared/types/__fixtures__/repository-context.json';
import { BackendError } from './backend-transport-types';
import { LiveWorkspacesClient, WORKSPACE_LIST_PAGE_TIMEOUT_MS } from './live-workspaces-client';
import { CreateWorkspaceRequestSchema } from '$shared/schemas';
import { appClient } from '$lib/client';
import { fetchWorkspaceDetail } from '$features/workspace/workspace-detail-hydration';

const mockedRequest = vi.mocked(backendRequest);
const LIST_OPTIONS = { timeoutMs: WORKSPACE_LIST_PAGE_TIMEOUT_MS };

describe('LiveWorkspacesClient mutations (fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('create forwards workspace.create with the request + an idempotencyKey and 300s timeout override', async () => {
    mockedRequest.mockResolvedValueOnce({ id: 'ws-1' });
    const client = new LiveWorkspacesClient();

    const result = await client.create({
      title: 'New WS',
      scope: 'apps/web',
    } as CreateWorkspaceRequest);

    expect(result).toEqual({ success: true });
    // The 300s override outlasts the daemon's 100s base fetch bound plus the
    // per-repo lock wait, provisioning and a cold ACP session open, so a slow
    // but successful create never shows a client timeout (brief M5).
    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.create',
      expect.objectContaining({
        title: 'New WS',
        scope: 'apps/web',
        idempotencyKey: expect.any(String),
      }),
      { timeoutMs: 300_000 },
    );
  });

  it('create forwards skipBaseRefresh on the wire (PROTOCOL §5.1, Continue from last-fetched)', async () => {
    mockedRequest.mockResolvedValueOnce({ id: 'ws-1' });
    const client = new LiveWorkspacesClient();

    await client.create({ title: 'Continue', skipBaseRefresh: true } as CreateWorkspaceRequest);

    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.create',
      expect.objectContaining({ skipBaseRefresh: true }),
      { timeoutMs: 300_000 },
    );
  });

  it('create surfaces a base-refresh-failed error with its code, readable message and data (PROTOCOL §9.2)', async () => {
    const error = Object.assign(
      new Error("Couldn't update main from origin: Permission denied (publickey)"),
      {
        rpcCode: -32603,
        data: {
          code: 'base-refresh-failed',
          category: 'auth-required',
          detail: 'git@github.com: Permission denied (publickey).',
          baseRef: 'main',
          remote: 'origin',
        },
      },
    );
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Worktree' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: "Couldn't update main from origin: Permission denied (publickey)",
      errorCode: 'base-refresh-failed',
      baseRefreshFailure: {
        category: 'auth-required',
        detail: 'git@github.com: Permission denied (publickey).',
        baseRef: 'main',
        remote: 'origin',
      },
    });
  });

  it('create keeps the error reason, so a cloud tenant can tell no machine apart (no-agent-machine)', async () => {
    const data = { code: 'placement-unavailable', reason: 'no-agent-machine', retryable: false };
    mockedRequest.mockRejectedValueOnce(
      Object.assign(new Error('No machine can run this workspace'), { data }),
    );
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Repo' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: 'No machine can run this workspace',
      errorCode: 'placement-unavailable',
      errorReason: 'no-agent-machine',
    });
  });

  it('create reads an unknown base-refresh category as other (PROTOCOL §9.2)', async () => {
    const error = Object.assign(new Error("Couldn't update main from origin: boom"), {
      data: {
        code: 'base-refresh-failed',
        category: 'brand-new',
        detail: 'boom',
        baseRef: 'main',
        remote: 'origin',
      },
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Worktree' } as CreateWorkspaceRequest);

    if (result.success) throw new Error('unreachable');
    expect(result.baseRefreshFailure?.category).toBe('other');
  });

  it('create folds a generic -32603 string data cause into the message (brief S1)', async () => {
    const error = Object.assign(new Error('Internal error'), {
      rpcCode: -32603,
      data: 'git worktree add failed: fatal: invalid reference: main',
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Generic' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: 'Internal error: git worktree add failed: fatal: invalid reference: main',
    });
  });

  it('create folds a normalized data.detail cause into the message (brief S1)', async () => {
    const error = Object.assign(new Error('Internal error'), {
      rpcCode: -32603,
      data: { detail: 'git fetch failed: Permission denied (publickey)' },
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Generic' } as CreateWorkspaceRequest);

    if (result.success) throw new Error('unreachable');
    expect(result.error).toBe('Internal error: git fetch failed: Permission denied (publickey)');
  });

  it('create forwards the FE-minted progressId on the wire (PROTOCOL §5.1 clone-progress correlation)', async () => {
    mockedRequest.mockResolvedValueOnce({ id: 'ws-1' });
    const client = new LiveWorkspacesClient();
    const progressId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

    await client.create({
      title: 'With progress',
      githubUrl: 'https://github.com/example/repo',
      progressId,
    } as CreateWorkspaceRequest);

    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.create',
      expect.objectContaining({ progressId }),
      { timeoutMs: 300_000 },
    );
    // The wire params (minus the per-call idempotencyKey) must satisfy the
    // shared request schema, which now admits progressId.
    const [, params] = mockedRequest.mock.calls[0];
    const { idempotencyKey: _ignored, ...request } = params as Record<string, unknown>;
    const parsed = CreateWorkspaceRequestSchema.parse(request);
    expect(parsed.progressId).toBe(progressId);
  });

  it('create forwards contextLinks on the wire (PROTOCOL §5.1)', async () => {
    mockedRequest.mockResolvedValueOnce({ id: 'ws-1' });
    const client = new LiveWorkspacesClient();
    const contextLinks = [
      {
        kind: 'pr' as const,
        url: 'https://github.com/acme/widgets/pull/42',
        owner: 'acme',
        repo: 'widgets',
        number: 42,
      },
      {
        kind: 'issue' as const,
        url: 'https://github.com/acme/widgets/issues/7',
        owner: 'acme',
        repo: 'widgets',
        number: 7,
      },
    ];

    await client.create({
      title: 'With context links',
      branch: 'feature/pr-head',
      baseRef: 'main',
      contextLinks,
    } as CreateWorkspaceRequest);

    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.create',
      expect.objectContaining({ contextLinks, branch: 'feature/pr-head', baseRef: 'main' }),
      { timeoutMs: 300_000 },
    );
    // The wire params (minus the per-call idempotencyKey) must satisfy the
    // shared request schema, which now admits contextLinks.
    const [, params] = mockedRequest.mock.calls[0];
    const { idempotencyKey: _ignored, ...request } = params as Record<string, unknown>;
    const parsed = CreateWorkspaceRequestSchema.parse(request);
    expect(parsed.contextLinks).toEqual(contextLinks);
  });

  it("create surfaces the daemon's { workspace } normalized on the result", async () => {
    // PROTOCOL §5.1: workspace.create → { workspace: Workspace }. The legacy
    // `workspace:create` bridge hands this to the creation flow as
    // `result.data` (navigation needs the new id).
    mockedRequest.mockResolvedValueOnce({
      workspace: {
        id: '33333333-3333-4333-8333-333333333333',
        title: 'Fresh',
        branch: 'intent/fresh',
        status: 'Active',
      },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Fresh' } as CreateWorkspaceRequest);

    expect(result.success).toBe(true);
    expect(result.workspace).toMatchObject({
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Fresh',
      branch: 'intent/fresh',
    });
  });

  it('create forwards origin and surfaces the daemon proposalOrigin report (intent-hq/intent#8086)', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspace: { id: 'ws-origin', title: 'Follow-up', branch: 'b', status: 'Active' },
      proposalOrigin: { proposalId: 'card-1', outcome: 'applied' },
    });
    const client = new LiveWorkspacesClient();
    const origin = { kind: 'proposal' as const, agentId: 'agent-1', proposalId: 'card-1' };

    const result = await client.create({ title: 'Follow-up', origin } as CreateWorkspaceRequest);

    const [method, params] = mockedRequest.mock.calls[0];
    expect(method).toBe('workspace.create');
    expect(CreateWorkspaceRequestSchema.parse(params).origin).toEqual(origin);
    expect(result.proposalOrigin).toEqual({ proposalId: 'card-1', outcome: 'applied' });
  });

  it('ignores a malformed proposalOrigin so the client fallback stays on', async () => {
    const client = new LiveWorkspacesClient();
    for (const proposalOrigin of [true, {}, 'x', { proposalId: 'card-1', outcome: 'maybe' }]) {
      mockedRequest.mockResolvedValueOnce({
        workspace: { id: 'ws-origin', title: 'Follow-up', branch: 'b', status: 'Active' },
        proposalOrigin,
      });
      const result = await client.create({ title: 'Follow-up' } as CreateWorkspaceRequest);
      expect(result.success).toBe(true);
      expect(result).not.toHaveProperty('proposalOrigin');
    }
  });

  it('open sends the exact workspace.get request and unwraps the protocol response', async () => {
    const workspace = {
      id: '77777777-7777-4777-8777-777777777777',
      title: 'Warm refresh workspace',
      branch: 'intent/warm-refresh',
      status: 'Active',
    };
    mockedRequest.mockResolvedValueOnce({ workspace });
    const client = new LiveWorkspacesClient();

    const result = await client.open(workspace.id);

    expect(mockedRequest).toHaveBeenCalledOnce();
    expect(mockedRequest).toHaveBeenCalledWith('workspace.get', { workspaceId: workspace.id });
    expect(result).toMatchObject({ id: workspace.id, title: workspace.title });
  });

  it.each(['high', '', undefined])(
    'forwards initial effort %j without a second mutation',
    async (reasoningEffort) => {
      const initialAgent = {
        name: 'Developer',
        nameExplicitlySet: false,
        rememberSpecialist: true,
        specialist: 'developer',
        model: 'gpt-fixture',
        provider: 'codex',
        prompt: 'Build the thing',
        ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      };
      const agent = {
        id: 'agent-daemon-1',
        workspaceId: 'ws-effort',
        name: 'Developer',
        model: 'gpt-fixture',
        provider: 'codex',
        status: 'idle',
        ...(reasoningEffort ? { reasoningEffort } : {}),
      };
      mockedRequest.mockResolvedValueOnce({
        workspace: { id: 'ws-effort', title: 'Effort', branch: 'effort', status: 'Active' },
        initialAgent: agent,
      });
      const result = await new LiveWorkspacesClient().create({
        idempotencyKey: 'effort-create',
        repositoryPath: '/repo',
        initialAgent,
      });
      expect(mockedRequest).toHaveBeenCalledExactlyOnceWith(
        'workspace.create',
        { idempotencyKey: 'effort-create', repositoryPath: '/repo', initialAgent },
        { timeoutMs: 300_000 },
      );
      expect(result).toMatchObject({
        success: true,
        workspace: { id: 'ws-effort' },
        initialAgent: agent,
      });
    },
  );

  it.each([undefined, 'エージェント', 'Agente'])(
    'preserves General name omission or explicit custom name %j on the wire',
    async (name) => {
      const initialAgent = {
        ...(name !== undefined ? { name } : {}),
        nameExplicitlySet: name !== undefined,
        rememberSpecialist: true,
        provider: 'codex',
      };
      const agent = {
        id: 'agent-general',
        workspaceId: 'ws-general',
        name: name ?? 'Agent',
        provider: 'codex',
        status: 'idle',
      };
      mockedRequest.mockResolvedValueOnce({
        workspace: { id: 'ws-general', title: 'General', branch: 'general', status: 'Active' },
        initialAgent: agent,
      });
      const request = { idempotencyKey: 'general-create', repositoryPath: '/repo', initialAgent };
      const result = await new LiveWorkspacesClient().create(request);
      expect(mockedRequest).toHaveBeenCalledExactlyOnceWith('workspace.create', request, {
        timeoutMs: 300_000,
      });
      expect(result).toMatchObject({ success: true, initialAgent: agent });
    },
  );

  it('create surfaces the daemon-assigned initialAgent on the result', async () => {
    // When the request carries an `initialAgent`, the daemon assigns the
    // agent id and returns the created projection as `initialAgent` — the
    // client surfaces it verbatim so callers adopt the id.
    mockedRequest.mockResolvedValueOnce({
      workspace: {
        id: '44444444-4444-4444-8444-444444444444',
        title: 'With agent',
        status: 'Active',
      },
      initialAgent: { id: 'agent-daemon-1', name: 'Coordinator' },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'With agent' } as CreateWorkspaceRequest);

    expect(result.success).toBe(true);
    expect(result.initialAgent).toMatchObject({ id: 'agent-daemon-1', name: 'Coordinator' });
  });

  it('create fails loudly when the daemon returns an initialAgent without a valid id', async () => {
    // Wire divergence: an initialAgent projection without a daemon-assigned
    // id must surface as an error, not be masked as "no initialAgent".
    mockedRequest.mockResolvedValueOnce({
      workspace: {
        id: '66666666-6666-4666-8666-666666666666',
        title: 'Bad agent',
        status: 'Active',
      },
      initialAgent: { name: 'Coordinator' },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Bad agent' } as CreateWorkspaceRequest);

    expect(result.success).toBe(false);
    expect(result.error).toContain('initialAgent');
  });

  it('create omits initialAgent from the result when the daemon returns none', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspace: { id: '55555555-5555-4555-8555-555555555555', title: 'Bare', status: 'Active' },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Bare' } as CreateWorkspaceRequest);

    expect(result.success).toBe(true);
    expect(result.initialAgent).toBeUndefined();
  });

  it('create folds a daemon error into { success: false, error }', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('worktree add failed'));
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Broken' } as CreateWorkspaceRequest);

    expect(result).toEqual({ success: false, error: 'worktree add failed' });
  });

  it("create surfaces the daemon's structured error.data.code as errorCode", async () => {
    // monorepo#761: workspace.create rejects an unresolvable base ref with
    // JSON-RPC -32602 and error.data = { code: "base-ref-unresolvable",
    // baseRef }. The transport mirrors data onto the thrown error; create
    // surfaces the code so ProposalCard can key off it instead of the prose.
    const error = Object.assign(new Error("cannot resolve base ref 'nope'"), {
      data: { code: 'base-ref-unresolvable', baseRef: 'nope' },
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Bad ref' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: "cannot resolve base ref 'nope'",
      errorCode: 'base-ref-unresolvable',
    });
  });

  it("create surfaces a classified clone failure's code and detail-bearing message", async () => {
    // monorepo#826 (PROTOCOL §9.1): workspace.create clone failures carry
    // error.message = "workspace.create clone failed (<category>): <detail>"
    // and error.data = { code: "<category>", detail } — the FE must surface
    // both so onboarding never shows a bare "Internal error".
    const error = Object.assign(
      new Error(
        "workspace.create clone failed (auth-required): fatal: could not read Username for 'https://github.com': terminal prompts disabled",
      ),
      {
        data: {
          code: 'auth-required',
          detail:
            "fatal: could not read Username for 'https://github.com': terminal prompts disabled",
        },
      },
    );
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Private repo' } as CreateWorkspaceRequest);

    expect(result.success).toBe(false);
    if (result.success) throw new Error('unreachable');
    expect(result.errorCode).toBe('auth-required');
    expect(result.error).toContain('terminal prompts disabled');
    expect(result.error).not.toBe('Internal error');
  });

  it('create surfaces the created workspace and agent of a remote launch-failed error', async () => {
    // PROTOCOL nodes.md "Placement subset": the workspace and its initial
    // agent were committed, only the remote start failed.
    const error = Object.assign(new Error('initial agent launch failed'), {
      data: {
        code: 'launch-failed',
        retryable: false,
        workspaceId: 'ws-9',
        launch: { agentId: 'agent-9', state: 'failed' },
        cause: { code: 'provider-exited', message: 'provider exited' },
      },
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Remote' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: 'initial agent launch failed',
      errorCode: 'launch-failed',
      launchFailure: { workspaceId: 'ws-9', agentId: 'agent-9', cause: 'provider exited' },
    });
  });

  it('create omits launchFailure when a launch-failed error names no workspace', async () => {
    const error = Object.assign(new Error('launch failed'), { data: { code: 'launch-failed' } });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Remote' } as CreateWorkspaceRequest);

    expect(result).toEqual({ success: false, error: 'launch failed', errorCode: 'launch-failed' });
  });

  it('create omits errorCode when the daemon error carries no string data.code', async () => {
    const error = Object.assign(new Error('boom'), { data: { detail: 'no code here' } });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'No code' } as CreateWorkspaceRequest);

    expect(result).toEqual({ success: false, error: 'boom' });
    expect('errorCode' in result).toBe(false);
  });

  it("create surfaces the bridge-mapped code for an older daemon's bare -32602", async () => {
    // Older daemons reject an unresolvable base ref with a bare -32602 and no
    // structured data; the main-process bridge (json-rpc-errors.ts) then
    // injects the mapped code, so errorCode arrives as "INVALID_PARAMS" — NOT
    // absent. ProposalCard's prose regex is what carries those daemons; do not
    // "simplify" the fallback away on the assumption errorCode is missing.
    const error = Object.assign(new Error("cannot resolve base ref 'nope'"), {
      data: { code: 'INVALID_PARAMS' },
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    const result = await client.create({ title: 'Old daemon' } as CreateWorkspaceRequest);

    expect(result).toEqual({
      success: false,
      error: "cannot resolve base ref 'nope'",
      errorCode: 'INVALID_PARAMS',
    });
  });

  it('create generates a distinct idempotencyKey per call', async () => {
    mockedRequest.mockResolvedValue({ id: 'ws-x' });
    const client = new LiveWorkspacesClient();

    await client.create({ title: 'A' } as CreateWorkspaceRequest);
    await client.create({ title: 'B' } as CreateWorkspaceRequest);

    const firstKey = (mockedRequest.mock.calls[0][1] as { idempotencyKey: string }).idempotencyKey;
    const secondKey = (mockedRequest.mock.calls[1][1] as { idempotencyKey: string }).idempotencyKey;
    expect(firstKey).not.toEqual(secondKey);
  });

  it('create preserves a proposal idempotencyKey on the exact workspace.create wire request', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspace: {
        id: '77777777-7777-4777-8777-777777777777',
        title: 'Sibling follow-up',
        branch: 'intent/sibling-follow-up',
        status: 'Active',
      },
    });
    const client = new LiveWorkspacesClient();
    const request: CreateWorkspaceRequest = {
      idempotencyKey: 'sibling-proposal-stable-key',
      title: 'Sibling follow-up',
      repositoryPath: '/repo/current',
      baseRef: 'feature/dependency',
      initialAgent: {
        name: 'Coordinator',
        prompt: 'Continue the separate follow-up.',
        specialist: 'implementor',
      },
    };

    const result = await client.create(request);

    expect(mockedRequest).toHaveBeenCalledExactlyOnceWith('workspace.create', request, {
      timeoutMs: 300_000,
    });
    expect(result).toMatchObject({
      success: true,
      workspace: { id: '77777777-7777-4777-8777-777777777777', title: 'Sibling follow-up' },
    });
  });

  it('create surfaces importedSession from workspace.create result', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspace: { id: 'ws-imp', title: 'Imported', branch: 'main', status: 'Active' },
      initialAgent: { id: 'agent-imp', name: 'Imported Session' },
      importedSession: { sessionId: 'sess-1', forked: false, messageCount: 4 },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.create({
      repositoryPath: '/repo',
      importSession: { provider: 'claude-code', sessionId: 'sess-1', prompt: 'Continue' },
    });

    expect(result).toMatchObject({
      success: true,
      workspace: { id: 'ws-imp' },
      initialAgent: { id: 'agent-imp' },
      importedSession: { sessionId: 'sess-1', forked: false, messageCount: 4 },
    });
  });

  it('create surfaces inline workspace and initialAgent on launch-failed', async () => {
    mockedRequest.mockRejectedValueOnce(
      Object.assign(new Error('launch failed'), {
        data: {
          code: 'launch-failed',
          workspaceId: 'ws-kept',
          launch: { agentId: 'agent-kept', state: 'failed' },
          cause: { code: 'remote-launch-failed', message: 'offline' },
          workspace: { id: 'ws-kept', title: 'Kept', branch: 'feat/x', status: 'Active' },
          initialAgent: { id: 'agent-kept', name: 'Developer' },
        },
      }),
    );
    const client = new LiveWorkspacesClient();

    const result = await client.create({ repositoryPath: '/repo' });

    expect(result).toMatchObject({
      success: false,
      errorCode: 'launch-failed',
      launchFailure: {
        workspaceId: 'ws-kept',
        agentId: 'agent-kept',
        cause: 'offline',
        workspace: { id: 'ws-kept', title: 'Kept' },
        initialAgent: { id: 'agent-kept', name: 'Developer' },
      },
    });
  });

  it('delete forwards workspace.delete with the workspaceId and 120s timeout override', async () => {
    mockedRequest.mockResolvedValueOnce({ id: 'ws-1' });
    const client = new LiveWorkspacesClient();

    expect(await client.delete('ws-1')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.delete',
      { workspaceId: 'ws-1' },
      { timeoutMs: 120_000 },
    );
  });

  it("delete forwards undoDelayMs and surfaces the daemon's scheduled deadline", async () => {
    mockedRequest.mockResolvedValueOnce({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    const client = new LiveWorkspacesClient();

    expect(await client.delete('ws-1', { undoDelayMs: 15_000 })).toEqual({
      success: true,
      scheduled: true,
      deleteAt: '2026-08-11T00:00:15.000Z',
    });
    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.delete',
      { workspaceId: 'ws-1', undoDelayMs: 15_000 },
      { timeoutMs: 120_000 },
    );
  });

  it('delete preserves the immediate wire shape when undoDelayMs is 0', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });
    const client = new LiveWorkspacesClient();

    expect(await client.delete('ws-1', { undoDelayMs: 0 })).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.delete',
      { workspaceId: 'ws-1' },
      { timeoutMs: 120_000 },
    );
  });

  it('findByPullRequest sends the PR URL and returns the documented rows', async () => {
    const rows = [
      { id: 'ws-2', title: 'Newer', archived: false, linkedAt: '2026-10-18T05:00:00.000Z' },
      { id: 'ws-1', title: 'Older', archived: true, linkedAt: '2026-10-17T05:00:00.000Z' },
    ];
    mockedRequest.mockResolvedValueOnce({ workspaces: rows });
    const client = new LiveWorkspacesClient();

    expect(await client.findByPullRequest('https://github.com/o/r/pull/7')).toEqual(rows);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.findByPullRequest', {
      url: 'https://github.com/o/r/pull/7',
    });
  });

  it('findByPullRequest rejects malformed results and rows, and transport errors', async () => {
    mockedRequest
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({
        workspaces: [{ id: 'ws-1', title: null, archived: false, linkedAt: 'x' }],
      })
      .mockRejectedValueOnce(
        new BackendError({
          code: 'INVALID_PARAMS',
          message: 'url is not a pull-request URL',
          data: { code: 'invalid-params' },
          rpcCode: -32602,
        }),
      );
    const client = new LiveWorkspacesClient();

    await expect(client.findByPullRequest('https://github.com/o/r/pull/7')).rejects.toThrow();
    await expect(client.findByPullRequest('https://github.com/o/r/pull/7')).rejects.toThrow();
    await expect(client.findByPullRequest('https://github.com/o/r/issues/7')).rejects.toThrow(
      'url is not a pull-request URL',
    );
  });

  it('cancelDelete forwards the request and surfaces race-safe outcomes', async () => {
    mockedRequest
      .mockResolvedValueOnce({ cancelled: true })
      .mockResolvedValueOnce({ cancelled: false });
    const client = new LiveWorkspacesClient();

    expect(await client.cancelDelete('ws-1')).toEqual({ success: true, cancelled: true });
    expect(mockedRequest).toHaveBeenCalledWith('workspace.cancelDelete', { workspaceId: 'ws-1' });
    expect(await client.cancelDelete('ws-1')).toEqual({ success: true, cancelled: false });
  });

  it('cancelDelete maps a transport error without throwing', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('daemon offline'));
    const client = new LiveWorkspacesClient();

    expect(await client.cancelDelete('ws-1')).toEqual({ success: false, error: 'daemon offline' });
  });

  it('setActive forwards workspace.setActive with the workspaceId', async () => {
    mockedRequest.mockResolvedValueOnce({ ok: true });
    const client = new LiveWorkspacesClient();

    expect(await client.setActive('ws-1')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('workspace.setActive', { workspaceId: 'ws-1' });
  });

  it('maps a daemon error to a failed MutationResult without throwing', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('workspace exists'));
    const client = new LiveWorkspacesClient();

    expect(await client.delete('ws-1')).toEqual({ success: false, error: 'workspace exists' });
  });
});

describe('LiveWorkspacesClient.get (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('keeps a served home and drops one outside the contract (nodes.md "Workspace homes")', async () => {
    const home = {
      homeId: 'h-1',
      nodeId: 'd-mac-studio',
      name: 'Mac Studio',
      state: 'detached',
      since: '2026-11-12T09:42:00Z',
      lastBackupAt: '2026-11-12T09:41:00Z',
      backupWarning: true,
    };
    const base = { id: 'ws-home', title: 'Home', branch: 'main', status: 'Active' };
    mockedRequest.mockResolvedValueOnce({ workspace: { ...base, home } });
    const client = new LiveWorkspacesClient();
    expect((await client.get('ws-home'))?.home).toEqual(home);

    mockedRequest.mockResolvedValueOnce({ workspace: { ...base, home: { name: 'x' } } });
    const served = await new LiveWorkspacesClient().get('ws-home');
    expect(served).toMatchObject({ id: 'ws-home' });
    expect(served && 'home' in served).toBe(false);
  });

  it('shares one in-flight workspace.get between open() and the on-demand detail helper', async () => {
    const workspace = {
      id: '88888888-8888-4888-8888-888888888888',
      title: 'Shared read',
      branch: 'intent/shared-read',
      status: 'Active',
    };
    let resolveRequest: ((value: { workspace: unknown }) => void) | undefined;
    mockedRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const client = appClient.workspaces as LiveWorkspacesClient;
    const getSpy = vi.spyOn(client, 'get');

    const opened = client.open(workspace.id);
    const detail = fetchWorkspaceDetail(workspace.id);
    // The helper resolves `$lib/client` lazily — wait until its read has
    // reached the client seam before asserting the wire count.
    await vi.waitFor(() => expect(getSpy).toHaveBeenCalledTimes(2));

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.get', { workspaceId: workspace.id });
    resolveRequest?.({ workspace });
    const [fromOpen, fromDetail] = await Promise.all([opened, detail]);
    expect(fromOpen).toMatchObject({ id: workspace.id, title: workspace.title });
    expect(fromDetail).toMatchObject({ id: workspace.id, title: workspace.title });
    expect(mockedRequest).toHaveBeenCalledTimes(1);
    getSpy.mockRestore();
  });

  it('does not share reads across different workspace ids', async () => {
    const idA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const idB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    mockedRequest
      .mockResolvedValueOnce({ workspace: { id: idA, title: 'A' } })
      .mockResolvedValueOnce({ workspace: { id: idB, title: 'B' } });
    const client = new LiveWorkspacesClient();

    const [a, b] = await Promise.all([client.get(idA), client.get(idB)]);

    expect(mockedRequest).toHaveBeenCalledTimes(2);
    expect(a).toMatchObject({ id: idA });
    expect(b).toMatchObject({ id: idB });
  });

  it('clears a failed single-flight read so a later call can retry', async () => {
    const id = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
    mockedRequest
      .mockRejectedValueOnce(new Error('workspace.get timed out'))
      .mockResolvedValueOnce({ workspace: { id, title: 'Recovered' } });
    const client = new LiveWorkspacesClient();

    await expect(client.get(id)).rejects.toThrow('timed out');
    await expect(client.get(id)).resolves.toMatchObject({ id, title: 'Recovered' });

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });
});

describe('LiveWorkspacesClient.list (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('coalesces concurrent reads with the same archive scope into one wire request', async () => {
    let resolveRequest: ((value: { workspaces: unknown[] }) => void) | undefined;
    mockedRequest.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );
    const client = new LiveWorkspacesClient();

    const first = client.list({ includeArchived: true });
    const second = client.list({ includeArchived: true });

    expect(mockedRequest).toHaveBeenCalledTimes(1);
    resolveRequest?.({ workspaces: [] });
    await expect(Promise.all([first, second])).resolves.toEqual([[], []]);
  });

  it('gives every page the long list timeout so one slow page does not restart the read', async () => {
    mockedRequest
      .mockResolvedValueOnce({
        workspaces: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' }],
        nextToken: 'page-2',
      })
      .mockResolvedValueOnce({
        workspaces: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2' }],
        nextToken: null,
      });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list({ includeArchived: true });

    expect(workspaces.map((workspace) => workspace.id)).toEqual([
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
      'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
    ]);
    expect(WORKSPACE_LIST_PAGE_TIMEOUT_MS).toBeGreaterThan(30_000);
    expect(mockedRequest.mock.calls).toEqual([
      ['workspace.list', { includeArchived: true }, { timeoutMs: WORKSPACE_LIST_PAGE_TIMEOUT_MS }],
      [
        'workspace.list',
        { includeArchived: true, nextToken: 'page-2' },
        { timeoutMs: WORKSPACE_LIST_PAGE_TIMEOUT_MS },
      ],
    ]);
  });

  it('clears a failed single-flight read so a later call can retry', async () => {
    mockedRequest
      .mockRejectedValueOnce(new Error('workspace.list timed out'))
      .mockResolvedValueOnce({ workspaces: [] });
    const client = new LiveWorkspacesClient();

    await expect(client.list({ includeArchived: true })).rejects.toThrow('timed out');
    await expect(client.list({ includeArchived: true })).resolves.toEqual([]);

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });

  it('sends workspace.list and passes the BE-owned displayStatus through normalization', async () => {
    // intent-hq/intentd#600: the daemon computes the current-cycle
    // `displayStatus` (snake_case wire values) and the FE renders it verbatim
    // — the normalizer must not strip or remap it.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          title: 'Rollup ws',
          branch: 'intent/rollup',
          status: 'Active',
          displayStatus: 'in_progress',
          createdAt: '2026-07-01T00:00:00.000Z',
          updatedAt: '2026-07-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list({ includeArchived: true });

    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.list',
      { includeArchived: true },
      LIST_OPTIONS,
    );
    expect(workspaces).toHaveLength(1);
    expect(workspaces[0]).toMatchObject({
      id: '11111111-1111-4111-8111-111111111111',
      title: 'Rollup ws',
      displayStatus: 'in_progress',
    });
  });

  it('never opts in to retired rows unless includeRetired is passed', async () => {
    mockedRequest
      .mockResolvedValueOnce({ workspaces: [] })
      .mockResolvedValueOnce({ workspaces: [] });
    const client = new LiveWorkspacesClient();

    await client.list({ includeArchived: true });
    expect(mockedRequest).toHaveBeenLastCalledWith(
      'workspace.list',
      { includeArchived: true },
      LIST_OPTIONS,
    );

    await client.list({ includeArchived: true, includeRetired: true });
    expect(mockedRequest).toHaveBeenLastCalledWith(
      'workspace.list',
      { includeArchived: true, includeRetired: true },
      LIST_OPTIONS,
    );
  });

  it('never shares an in-flight retired read between callers', async () => {
    mockedRequest
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(new Promise(() => {}));
    const client = new LiveWorkspacesClient();

    void client.list({ includeArchived: true, includeRetired: true });
    void client.list({ includeArchived: true, includeRetired: true });

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });

  it('keeps separate single-flight entries per archive/retire scope', async () => {
    mockedRequest
      .mockReturnValueOnce(new Promise(() => {}))
      .mockReturnValueOnce(new Promise(() => {}));
    const client = new LiveWorkspacesClient();

    void client.list({ includeArchived: true });
    void client.list({ includeArchived: true, includeRetired: true });

    expect(mockedRequest).toHaveBeenCalledTimes(2);
  });

  it('normalizes the Retired status and keeps retiredAt', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          title: 'Retired ws',
          branch: 'intent/retired',
          status: 'Retired',
          archived: true,
          retiredAt: '2026-10-20T00:00:00.000Z',
          createdAt: '2026-07-01T00:00:00.000Z',
          updatedAt: '2026-07-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const [row] = await client.list({ includeArchived: true, includeRetired: true });

    expect(row).toMatchObject({ status: 'Retired', retiredAt: '2026-10-20T00:00:00.000Z' });
  });

  it("passes the 'idle' wire value through normalization (intentd#793)", async () => {
    // intentd#793 folds live agent activity into the derivation: a quiet
    // task-stage rollup reaches the wire as `idle`, consumed verbatim.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          title: 'Quiet ws',
          branch: 'intent/quiet',
          status: 'Active',
          displayStatus: 'idle',
          activity: 'idle',
          createdAt: '2026-07-01T00:00:00.000Z',
          updatedAt: '2026-07-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('workspace.list', undefined, LIST_OPTIONS);
    expect(workspaces[0]?.displayStatus).toBe('idle');
  });

  it('passes a needs_attention snapshot through normalization verbatim', async () => {
    // Step-0 attention rollup (PROTOCOL §5.1): `needs_attention` outranks
    // every other displayStatus, including `in_progress`. The list snapshot
    // must surface it verbatim — the renderer maps derive the needs-attention
    // state from this entity value, with no local re-derivation.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '44444444-4444-4444-8444-444444444444',
          title: 'Attention ws',
          branch: 'intent/attention',
          status: 'Active',
          displayStatus: 'needs_attention',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('workspace.list', undefined, LIST_OPTIONS);
    expect(workspaces[0]).toMatchObject({
      id: '44444444-4444-4444-8444-444444444444',
      displayStatus: 'needs_attention',
    });
  });

  it('leaves displayStatus undefined when an older daemon omits the field', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          title: 'Legacy ws',
          branch: 'intent/legacy',
          status: 'Active',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('workspace.list', undefined, LIST_OPTIONS);
    expect(workspaces[0]?.displayStatus).toBeUndefined();
  });

  it('passes the membership summary through normalization (intent-hq/intentd#1868)', async () => {
    // `ownerPrincipalId` / `myRole` / `memberCount` ride every workspace
    // payload once the daemon tracks members; the normalizer retains them
    // verbatim so chat can gate author identity on `memberCount >= 2`.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          title: 'Shared ws',
          branch: 'intent/shared',
          status: 'Active',
          ownerPrincipalId: 'principal-owner',
          myRole: 'collaborator',
          canManage: true,
          memberCount: 2,
          createdAt: '2026-09-01T00:00:00.000Z',
          updatedAt: '2026-09-01T00:00:00.000Z',
        },
        {
          id: '77777777-7777-4777-8777-777777777777',
          title: 'Legacy ws',
          branch: 'intent/legacy',
          status: 'Active',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(workspaces[0]).toMatchObject({
      ownerPrincipalId: 'principal-owner',
      myRole: 'collaborator',
      canManage: true,
      memberCount: 2,
    });
    expect(workspaces[1]?.myRole).toBeUndefined();
    expect(workspaces[1]?.memberCount).toBeUndefined();
    expect(workspaces[1]?.ownerPrincipalId).toBeUndefined();
    expect(workspaces[1]?.canManage).toBeUndefined();
  });

  it('passes the BE-owned attention flag through normalization (PROTOCOL §5.1 / §9.9)', async () => {
    // The daemon serves `attention` on every `workspace.*` Workspace payload
    // (snake_case wire values `none`/`unread`/`review_required`); the
    // normalizer must retain it verbatim so unread indicators can render it.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '55555555-5555-4555-8555-555555555555',
          title: 'Unread ws',
          branch: 'intent/unread',
          status: 'Active',
          attention: 'unread',
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('workspace.list', undefined, LIST_OPTIONS);
    expect(workspaces[0]).toMatchObject({
      id: '55555555-5555-4555-8555-555555555555',
      attention: 'unread',
    });
  });

  it('leaves attention undefined when an older daemon omits the field', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '66666666-6666-4666-8666-666666666666',
          title: 'Legacy attention ws',
          branch: 'intent/legacy-attention',
          status: 'Active',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(workspaces[0]?.attention).toBeUndefined();
  });

  it('passes the BE-derived waiting flag through normalization (PROTOCOL §5.1)', async () => {
    // The daemon serves the orthogonal `waiting` flag on `workspace.*`
    // Workspace payloads when the workspace's agents are purely waiting on
    // external conditions; the normalizer must retain it verbatim.
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '77777777-7777-4777-8777-777777777777',
          title: 'Waiting ws',
          branch: 'intent/waiting',
          status: 'Active',
          waiting: true,
          createdAt: '2026-08-01T00:00:00.000Z',
          updatedAt: '2026-08-01T00:00:00.000Z',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(mockedRequest).toHaveBeenCalledWith('workspace.list', undefined, LIST_OPTIONS);
    expect(workspaces[0]).toMatchObject({
      id: '77777777-7777-4777-8777-777777777777',
      waiting: true,
    });
  });

  it('leaves waiting undefined when an older daemon omits the field (reads as not waiting)', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspaces: [
        {
          id: '88888888-8888-4888-8888-888888888888',
          title: 'Legacy waiting ws',
          branch: 'intent/legacy-waiting',
          status: 'Active',
        },
      ],
    });
    const client = new LiveWorkspacesClient();

    const workspaces = await client.list();

    expect(workspaces[0]?.waiting).toBeUndefined();
  });
});

describe('LiveWorkspacesClient update/archive/unarchive (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it("update maps the FE id to workspaceId and surfaces the daemon's updated workspace", async () => {
    const wsId = '0f7a13d7-5a96-455a-9aaf-e62303a8f2d1';
    // PROTOCOL §5.1: workspace.update returns { workspace: Workspace }.
    mockedRequest.mockResolvedValueOnce({
      workspace: { id: wsId, title: 'Renamed', branch: 'main', status: 'active' },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.update({ id: wsId, title: 'Renamed' } as UpdateWorkspaceRequest);

    expect(mockedRequest).toHaveBeenCalledWith('workspace.update', {
      workspaceId: wsId,
      title: 'Renamed',
    });
    expect(result.success).toBe(true);
    expect(result.workspace).toMatchObject({ id: wsId, title: 'Renamed', branch: 'main' });
  });

  it('update folds a daemon error into a failed result without throwing', async () => {
    mockedRequest.mockRejectedValueOnce(new Error('update failed'));
    const client = new LiveWorkspacesClient();

    expect(await client.update({ id: 'ws-1', title: 'X' } as UpdateWorkspaceRequest)).toEqual({
      success: false,
      error: 'update failed',
    });
  });

  it('archive forwards workspace.archive with the workspaceId', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });
    const client = new LiveWorkspacesClient();

    expect(await client.archive('ws-1')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('workspace.archive', { workspaceId: 'ws-1' });
  });

  it('unarchive forwards workspace.unarchive with the workspaceId (archive undo)', async () => {
    mockedRequest.mockResolvedValueOnce({ success: true });
    const client = new LiveWorkspacesClient();

    expect(await client.unarchive('ws-1')).toEqual({ success: true });
    expect(mockedRequest).toHaveBeenCalledWith('workspace.unarchive', { workspaceId: 'ws-1' });
  });

  it('retire forwards workspace.retire and surfaces the retired workspace', async () => {
    mockedRequest.mockResolvedValueOnce({
      workspace: {
        id: '55555555-5555-4555-8555-555555555555',
        title: 'Old work',
        branch: 'intent/old',
        status: 'Retired',
        archived: true,
        archivedAt: '2026-10-01T00:00:00.000Z',
        retiredAt: '2026-10-20T00:00:00.000Z',
      },
    });
    const client = new LiveWorkspacesClient();

    const result = await client.retire('55555555-5555-4555-8555-555555555555');

    expect(mockedRequest).toHaveBeenCalledWith(
      'workspace.retire',
      { workspaceId: '55555555-5555-4555-8555-555555555555' },
      { timeoutMs: 180_000 },
    );
    expect(result.success).toBe(true);
    expect(result.workspace).toMatchObject({
      id: '55555555-5555-4555-8555-555555555555',
      status: 'Retired',
      retiredAt: '2026-10-20T00:00:00.000Z',
    });
  });

  it('retire folds the daemon error code (retire-unsupported) into the result', async () => {
    mockedRequest.mockRejectedValueOnce(
      Object.assign(new Error('workspace cannot be retired'), {
        data: { code: 'retire-unsupported', checkoutMode: 'cow' },
      }),
    );
    const client = new LiveWorkspacesClient();

    expect(await client.retire('ws-1')).toEqual({
      success: false,
      error: 'workspace cannot be retired',
      errorCode: 'retire-unsupported',
      errorData: { code: 'retire-unsupported', checkoutMode: 'cow' },
    });
  });

  it('retire passes a retire-refused error.data through as sent', async () => {
    const data = {
      code: 'retire-refused',
      reason: 'remote-agents',
      machines: [{ machineId: 'm-1', name: 'Mac Studio', online: false, agents: 1 }],
    };
    mockedRequest.mockRejectedValueOnce(
      Object.assign(new Error('workspace ws-1 cannot be retired yet: …'), { data }),
    );
    const client = new LiveWorkspacesClient();

    expect(await client.retire('ws-1')).toEqual({
      success: false,
      error: 'workspace ws-1 cannot be retired yet: …',
      errorCode: 'retire-refused',
      errorData: data,
    });
  });
});

describe('LiveWorkspacesClient.getTokenUsage (PROTOCOL §5.23, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  const totals = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 };
  const base = { byAgentId: {}, totals, byModel: {}, lastScanAt: null };
  const rows = ['\uE000', '\u{10000}'].map((model) => ({
    agentId: 'agent-a',
    model,
    totals,
    humanMessages: 0,
    agentMessages: 1,
  }));

  it.each([{}, { byAgentModel: [] }, { byAgentModel: rows }])(
    'preserves optional matrix presence and producer order: %j',
    async (matrix) => {
      const tokenUsage = { ...base, ...matrix };
      mockedRequest.mockResolvedValueOnce({ tokenUsage });
      const result = await new LiveWorkspacesClient().getTokenUsage('ws-abc');
      expect(result).toEqual(tokenUsage);
      expect(Object.hasOwn(result!, 'byAgentModel')).toBe(Object.hasOwn(matrix, 'byAgentModel'));
      expect(mockedRequest).toHaveBeenCalledExactlyOnceWith('workspace.getTokenUsage', {
        workspaceId: 'ws-abc',
      });
    },
  );

  it.each([[...rows].reverse(), [rows[0], rows[0]]])(
    'rejects unsorted and duplicate wire matrices without repairing them: %j',
    async (...byAgentModel) => {
      const original = structuredClone(byAgentModel);
      mockedRequest.mockResolvedValueOnce({ tokenUsage: { ...base, byAgentModel } });
      await expect(new LiveWorkspacesClient().getTokenUsage('ws-abc')).rejects.toThrow();
      expect(byAgentModel).toEqual(original);
    },
  );

  it('sends workspace.getTokenUsage with the workspaceId and unwraps the tokenUsage envelope', async () => {
    // PROTOCOL §5.23 response shape, verbatim.
    const tokenUsage = {
      byAgentId: {
        'agent-123': {
          inputTokens: 12000,
          outputTokens: 3400,
          cacheReadTokens: 8000,
          cacheCreationTokens: 1200,
        },
      },
      byModel: {
        'opus-4.8': {
          inputTokens: 12000,
          outputTokens: 3400,
          cacheReadTokens: 8000,
          cacheCreationTokens: 1200,
        },
      },
      byAgentModel: [
        {
          agentId: 'agent-123',
          model: 'opus-4.8',
          totals: {
            inputTokens: 12000,
            outputTokens: 3400,
            cacheReadTokens: 8000,
            cacheCreationTokens: 1200,
          },
          humanMessages: 3,
          agentMessages: 4,
        },
      ],
      totals: {
        inputTokens: 12000,
        outputTokens: 3400,
        cacheReadTokens: 8000,
        cacheCreationTokens: 1200,
      },
      lastScanAt: '2026-06-17T12:00:00Z',
    };
    mockedRequest.mockResolvedValueOnce({ tokenUsage });
    const client = new LiveWorkspacesClient();

    expect(await client.getTokenUsage('ws-abc')).toEqual(tokenUsage);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.getTokenUsage', {
      workspaceId: 'ws-abc',
    });
  });

  it('returns null when the result carries no tokenUsage object', async () => {
    mockedRequest.mockResolvedValueOnce({});
    const client = new LiveWorkspacesClient();

    expect(await client.getTokenUsage('ws-abc')).toBeNull();
  });

  it('rejects a malformed token usage matrix at the wire boundary', async () => {
    mockedRequest.mockResolvedValueOnce({
      tokenUsage: {
        byAgentId: {},
        totals: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 },
        byModel: {},
        byAgentModel: [
          {
            agentId: 'agent-a',
            model: 'model-a',
            totals: {
              inputTokens: 0,
              outputTokens: 0,
              cacheReadTokens: 0,
              cacheCreationTokens: 0,
            },
            humanMessages: -1,
            agentMessages: 0,
          },
        ],
        lastScanAt: null,
      },
    });

    await expect(new LiveWorkspacesClient().getTokenUsage('ws-abc')).rejects.toThrow();
  });

  it('passes provider cost through unchanged when the daemon reports it', async () => {
    // PROTOCOL §5.23 `cost` is optional and provider-reported (never estimated).
    const cost = { amount: 0.42, currency: 'USD' };
    const entry = {
      inputTokens: 12000,
      outputTokens: 3400,
      cacheReadTokens: 8000,
      cacheCreationTokens: 1200,
      cost,
    };
    const tokenUsage = {
      byAgentId: { 'agent-123': entry },
      byModel: { 'opus-4.8': entry },
      totals: entry,
      lastScanAt: '2026-06-17T12:00:00Z',
    };
    mockedRequest.mockResolvedValueOnce({ tokenUsage });
    const client = new LiveWorkspacesClient();

    expect(await client.getTokenUsage('ws-abc')).toEqual(tokenUsage);
  });
});

describe('LiveWorkspacesClient.listPullRequests (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('collects all pages via nextToken and returns the merged pull requests', async () => {
    const pr1 = {
      id: '1',
      number: 1,
      url: 'https://github.com/intent-hq/intent/pull/1',
      title: 'PR 1',
      status: 'open',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    const pr2 = {
      id: '2',
      number: 2,
      url: 'https://github.com/intent-hq/intent/pull/2',
      title: 'PR 2',
      status: 'merged',
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:01:00Z',
    };
    mockedRequest
      .mockResolvedValueOnce({ pullRequests: [pr1], total: 2, nextToken: 'tok-1' })
      .mockResolvedValueOnce({ pullRequests: [pr2], total: 2, nextToken: null });
    const client = new LiveWorkspacesClient();

    expect(await client.listPullRequests('ws-abc')).toEqual([pr1, pr2]);
    expect(mockedRequest).toHaveBeenNthCalledWith(1, 'workspace.listPullRequests', {
      workspaceId: 'ws-abc',
    });
    expect(mockedRequest).toHaveBeenNthCalledWith(2, 'workspace.listPullRequests', {
      workspaceId: 'ws-abc',
      nextToken: 'tok-1',
    });
  });

  it('returns null when an older daemon rejects with -32601 METHOD_NOT_FOUND', async () => {
    mockedRequest.mockRejectedValueOnce(
      new BackendError({
        code: 'METHOD_NOT_FOUND',
        message: 'Method not found',
        rpcCode: -32601,
      }),
    );
    const client = new LiveWorkspacesClient();

    expect(await client.listPullRequests('ws-abc')).toBeNull();
  });

  it('propagates non-METHOD_NOT_FOUND errors', async () => {
    mockedRequest.mockRejectedValueOnce(
      new BackendError({
        code: 'NOT_FOUND',
        message: 'Workspace not found',
        rpcCode: -32602,
      }),
    );
    const client = new LiveWorkspacesClient();

    await expect(client.listPullRequests('ws-abc')).rejects.toThrow('Workspace not found');
  });
});

describe('LiveWorkspacesClient.diskUsage (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('sends workspace.diskUsage with the workspaceId and surfaces { diskUsage, refreshing }', async () => {
    // PROTOCOL §5.1 response shape, verbatim (background refresh in flight).
    const diskUsage = {
      bytes: 2_330_000_000,
      fileCount: 12345,
      computedAt: '2026-08-01T12:00:00Z',
      breakdown: [{ name: 'repo', bytes: 2_000_000_000, fileCount: 12000 }],
    };
    mockedRequest.mockResolvedValueOnce({ diskUsage, refreshing: true });
    const client = new LiveWorkspacesClient();

    expect(await client.diskUsage('ws-abc')).toEqual({ diskUsage, refreshing: true });
    expect(mockedRequest).toHaveBeenCalledWith('workspace.diskUsage', {
      workspaceId: 'ws-abc',
    });
  });

  it('omits diskUsage while the first walk runs (refreshing only)', async () => {
    mockedRequest.mockResolvedValueOnce({ refreshing: true });
    const client = new LiveWorkspacesClient();

    expect(await client.diskUsage('ws-abc')).toEqual({ refreshing: true });
  });

  it('returns refreshing:false when the daemon settles with no usage', async () => {
    mockedRequest.mockResolvedValueOnce({ refreshing: false });
    const client = new LiveWorkspacesClient();

    expect(await client.diskUsage('ws-abc')).toEqual({ refreshing: false });
  });

  it('returns null when the daemon predates the method (-32601 METHOD_NOT_FOUND)', async () => {
    mockedRequest.mockRejectedValueOnce(
      new BackendError({
        code: 'METHOD_NOT_FOUND',
        message: 'method not found',
        rpcCode: -32601,
      }),
    );
    const client = new LiveWorkspacesClient();

    expect(await client.diskUsage('ws-abc')).toBeNull();
  });

  it('propagates non-METHOD_NOT_FOUND errors', async () => {
    const error = new BackendError({
      code: 'INVALID_PARAMS',
      message: 'bad params',
      rpcCode: -32602,
    });
    mockedRequest.mockRejectedValueOnce(error);
    const client = new LiveWorkspacesClient();

    await expect(client.diskUsage('ws-abc')).rejects.toBe(error);
  });
});

describe('LiveWorkspacesClient context (PROTOCOL §5.1, fake transport)', () => {
  afterEach(() => vi.clearAllMocks());

  it('getContext sends workspaceId and unwraps items', async () => {
    const items = [
      {
        id: 'n1',
        type: 'note',
        title: 'note',
        provider: 'internal',
        noteId: 'n1',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    mockedRequest.mockResolvedValueOnce({ items });
    const client = new LiveWorkspacesClient();

    expect(await client.getContext('ws-abc')).toEqual(items);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.getContext', {
      workspaceId: 'ws-abc',
    });
  });

  it('getContext returns an empty array when items is missing / non-array', async () => {
    mockedRequest.mockResolvedValueOnce({});
    const client = new LiveWorkspacesClient();
    expect(await client.getContext('ws-abc')).toEqual([]);
  });

  it('updateContext forwards items as full-list replacement and returns persisted list', async () => {
    const items = [
      {
        id: 'u-1',
        type: 'url',
        title: 'docs',
        provider: 'browser',
        url: 'https://example.com',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    mockedRequest.mockResolvedValueOnce({ items });
    const client = new LiveWorkspacesClient();

    expect(await client.updateContext('ws-abc', items as never)).toEqual(items);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.updateContext', {
      workspaceId: 'ws-abc',
      items,
    });
  });

  // The context slice keys items by `id` and discriminates variants by `type`,
  // so rows missing either would corrupt the Collection. The client filters
  // those out at the seam before they reach the reducer.
  it('getContext filters out rows missing id or type before returning', async () => {
    const good = {
      id: 'n1',
      type: 'note',
      title: 'note',
      provider: 'internal',
      noteId: 'n1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    mockedRequest.mockResolvedValueOnce({
      items: [good, { title: 'missing id' }, { id: 'n2' }, null, 'n3'],
    });
    const client = new LiveWorkspacesClient();

    expect(await client.getContext('ws-abc')).toEqual([good]);
  });

  it('updateContext filters out rows missing id or type before returning', async () => {
    const good = {
      id: 'u-1',
      type: 'browser-url',
      title: 'docs',
      provider: 'browser',
      url: 'https://example.com',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };
    mockedRequest.mockResolvedValueOnce({
      items: [good, { id: 'u-2', title: 'missing type' }, { type: 'note' }],
    });
    const client = new LiveWorkspacesClient();

    expect(await client.updateContext('ws-abc', [good] as never)).toEqual([good]);
  });
});

describe('LiveWorkspacesClient primary client pin (PROTOCOL §5.1, fake transport)', () => {
  let stateSpy: ReturnType<typeof vi.spyOn> | null = null;

  function stubDaemonProtocolVersion(version: string | null) {
    stateSpy?.mockRestore();
    stateSpy = vi.spyOn(store, 'state', 'get').mockReturnValue({
      daemonHealth: {
        stats: version ? { protocolVersion: parseProtocolVersion(version) } : null,
      },
    } as never);
  }

  afterEach(() => {
    stateSpy?.mockRestore();
    stateSpy = null;
    vi.clearAllMocks();
  });

  it('getPrimaryClient sends workspace.getPrimaryClient on daemons supporting it', async () => {
    // fixture-protocol-version: workspace.getPrimaryClient gate boundary
    stubDaemonProtocolVersion('18.2');
    const primaryClient = {
      clientId: 'cli-desk',
      source: 'workspace',
      resolved: { clientId: 'cli-desk', name: 'Intent Desktop' },
    };
    mockedRequest.mockResolvedValueOnce({ primaryClient });
    const client = new LiveWorkspacesClient();

    expect(await client.getPrimaryClient('ws-abc')).toEqual(primaryClient);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.getPrimaryClient', {
      workspaceId: 'ws-abc',
    });
  });

  it('getPrimaryClient falls back to workspace.getBrowserClient on older daemons', async () => {
    // fixture-protocol-version: pre-rename daemon before workspace.getPrimaryClient
    stubDaemonProtocolVersion('18.1');
    const browserClient = {
      clientId: 'cli-desk',
      source: 'workspace',
      resolved: { clientId: 'cli-desk', name: 'Intent Desktop' },
    };
    mockedRequest.mockResolvedValueOnce({ browserClient });
    const client = new LiveWorkspacesClient();

    expect(await client.getPrimaryClient('ws-abc')).toEqual(browserClient);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.getBrowserClient', {
      workspaceId: 'ws-abc',
    });
  });

  it('getPrimaryClient falls back to workspace.getBrowserClient before protocolVersion is polled', async () => {
    stubDaemonProtocolVersion(null);
    const browserClient = { source: 'default', resolved: null };
    mockedRequest.mockResolvedValueOnce({ browserClient });
    const client = new LiveWorkspacesClient();

    expect(await client.getPrimaryClient('ws-abc')).toEqual(browserClient);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.getBrowserClient', {
      workspaceId: 'ws-abc',
    });
  });

  it('getPrimaryClient surfaces the unpinned default shape (no clientId, resolved may be null)', async () => {
    // fixture-protocol-version: workspace.getPrimaryClient gate boundary
    stubDaemonProtocolVersion('18.2');
    mockedRequest.mockResolvedValueOnce({ primaryClient: { source: 'default', resolved: null } });
    const client = new LiveWorkspacesClient();

    expect(await client.getPrimaryClient('ws-abc')).toEqual({ source: 'default', resolved: null });
  });

  it.each([
    ['an agent', { agentId: 'agent-1' }],
    ['a machine', { kind: 'machine', nodeId: 'd-garage' }],
    ['a cloud entry', { kind: 'cloud', cloudMachineId: 'e2b-team' }],
  ] as const)(
    'setHome sends the documented `to` for %s and returns the moving home',
    async (_, to) => {
      const home = {
        homeId: 'h-2',
        name: 'Garage node',
        state: 'moving',
        since: '2026-11-12T10:00:00Z',
        lastBackupAt: '2026-11-12T09:41:00Z',
      };
      mockedRequest.mockResolvedValueOnce({ home });
      const client = new LiveWorkspacesClient();

      expect(await client.setHome('ws-abc', to)).toEqual(home);
      expect(mockedRequest).toHaveBeenCalledWith('workspace.setHome', {
        workspaceId: 'ws-abc',
        to,
      });
    },
  );

  it('setHome propagates a documented refusal with its data.code', async () => {
    mockedRequest.mockRejectedValueOnce(
      new BackendError({
        code: 'INVALID_PARAMS',
        message: 'a move is already running',
        rpcCode: -32602,
        data: { code: 'home-moving' },
      }),
    );
    const client = new LiveWorkspacesClient();

    await expect(
      client.setHome('ws-abc', { kind: 'machine', nodeId: 'd-garage' }),
    ).rejects.toMatchObject({ rpcCode: -32602, data: { code: 'home-moving' } });
  });

  it('setHome rejects a result without a documented home', async () => {
    mockedRequest.mockResolvedValueOnce({ home: { state: 'moving' } });
    const client = new LiveWorkspacesClient();

    await expect(client.setHome('ws-abc', { agentId: 'agent-1' })).rejects.toThrow(
      'Invalid workspace.setHome response shape',
    );
  });

  it('setPrimaryClient sends workspace.setPrimaryClient on daemons supporting it', async () => {
    // fixture-protocol-version: workspace.setPrimaryClient gate boundary
    stubDaemonProtocolVersion('18.2');
    const primaryClient = {
      clientId: 'cli-laptop',
      source: 'workspace',
      resolved: { clientId: 'cli-laptop', name: 'Intent Desktop' },
    };
    mockedRequest.mockResolvedValueOnce({ primaryClient });
    const client = new LiveWorkspacesClient();

    expect(await client.setPrimaryClient('ws-abc', 'cli-laptop')).toEqual(primaryClient);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.setPrimaryClient', {
      workspaceId: 'ws-abc',
      clientId: 'cli-laptop',
    });
  });

  it('setPrimaryClient falls back to workspace.setBrowserClient on older daemons', async () => {
    // fixture-protocol-version: pre-rename daemon before workspace.setPrimaryClient
    stubDaemonProtocolVersion('18.1');
    const browserClient = {
      clientId: 'cli-laptop',
      source: 'workspace',
      resolved: { clientId: 'cli-laptop', name: 'Intent Desktop' },
    };
    mockedRequest.mockResolvedValueOnce({ browserClient });
    const client = new LiveWorkspacesClient();

    expect(await client.setPrimaryClient('ws-abc', 'cli-laptop')).toEqual(browserClient);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.setBrowserClient', {
      workspaceId: 'ws-abc',
      clientId: 'cli-laptop',
    });
  });

  it('setPrimaryClient sends an explicit JSON null to clear the pin', async () => {
    // fixture-protocol-version: workspace.setPrimaryClient gate boundary
    stubDaemonProtocolVersion('18.2');
    mockedRequest.mockResolvedValueOnce({
      primaryClient: { source: 'default', resolved: { clientId: 'cli-desk' } },
    });
    const client = new LiveWorkspacesClient();

    await client.setPrimaryClient('ws-abc', null);
    expect(mockedRequest).toHaveBeenCalledWith('workspace.setPrimaryClient', {
      workspaceId: 'ws-abc',
      clientId: null,
    });
  });

  it('setPrimaryClient propagates the daemon -32602 for an unknown clientId', async () => {
    // fixture-protocol-version: workspace.setPrimaryClient gate boundary
    stubDaemonProtocolVersion('18.2');
    mockedRequest.mockRejectedValueOnce(
      new BackendError({ code: 'INVALID_PARAMS', message: 'unknown clientId', rpcCode: -32602 }),
    );
    const client = new LiveWorkspacesClient();

    await expect(client.setPrimaryClient('ws-abc', 'cli-nope')).rejects.toMatchObject({
      rpcCode: -32602,
    });
  });

  it.each([
    ['an unknown source', { source: 'bogus', resolved: null }],
    // `clientId` is the pin: present exactly when `source: "workspace"`.
    ['source "workspace" without the pinned clientId', { source: 'workspace', resolved: null }],
    [
      'source "default" carrying a clientId',
      { source: 'default', clientId: 'cli-desk', resolved: null },
    ],
    [
      'a resolved entry without clientId',
      { source: 'workspace', clientId: 'cli-desk', resolved: { name: 'Intent Desktop' } },
    ],
  ])(
    'rejects a malformed primaryClient envelope (%s) instead of healing it',
    async (_case, bad) => {
      // fixture-protocol-version: workspace.getPrimaryClient gate boundary
      stubDaemonProtocolVersion('18.2');
      mockedRequest.mockResolvedValueOnce({ primaryClient: bad });
      const client = new LiveWorkspacesClient();

      await expect(client.getPrimaryClient('ws-abc')).rejects.toThrow(
        'Invalid workspace.getPrimaryClient response shape',
      );
    },
  );
});

describe('LiveWorkspacesClient bound inventory', () => {
  it('uses the captured inventory route and retires the delivered view without legacy reads', async () => {
    let retire = () => {};
    const release = vi.fn(async () => {});
    const read = vi.fn(async () => ({
      operationId: 'own',
      current: true,
      settlement: { status: 'fulfilled' as const, value: repositoryFixture },
    }));
    vi.mocked(captureBackendRepositoryRoute).mockResolvedValue({
      request: read as never,
      release,
      onRetired(handler) {
        retire = handler;
        return () => {};
      },
    });
    mockedRequest.mockClear();
    const handler = vi.fn();
    const request = { workspaceId: 'workspace-1', binding: 'guest-original', requestId: 'read-1' };
    const close = await new LiveWorkspacesClient().observeRepositoryContext(request, handler);
    await vi.waitFor(() =>
      expect(handler).toHaveBeenCalledWith({
        type: 'received',
        response: { request, context: repositoryFixture },
      }),
    );
    expect(mockedRequest).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledWith('workspace.repositoryContext', {
      workspaceId: 'workspace-1',
    });
    retire();
    expect(handler).toHaveBeenLastCalledWith({ type: 'retired', request });
    close();
    expect(release).toHaveBeenCalledOnce();
  });
});

it('opens selection editing through its explicit facade without a generic mutation', async () => {
  const root = { workspaceId: 'ws', kind: 'primary' as const };
  const session = {
    preview: {
      root,
      scope: { daemonId: 'A', authorityScopeId: 's', authorityGeneration: '1' },
      snapshot: {
        root,
        rootIncarnation: '1',
        selectionRevision: '0',
        selection: { kind: 'neverSaved' as const },
      },
      expiresAfterMs: 300000 as const,
    },
    onRetired: vi.fn(() => vi.fn()),
    confirm: vi.fn(),
    reconcile: vi.fn(),
    release: vi.fn(async () => {}),
  };
  vi.mocked(captureBackendRepositorySelection).mockResolvedValueOnce(session);
  mockedRequest.mockClear();
  const result = await new LiveWorkspacesClient().beginRepositorySelectionEdit(
    { root, editId: 'edit', admission: 'guest' },
    vi.fn(),
  );
  expect(captureBackendRepositorySelection).toHaveBeenCalledWith(root);
  expect(mockedRequest).not.toHaveBeenCalled();
  await result.release();
  expect(session.release).toHaveBeenCalledOnce();
});

it('uses the native preparation facade without any generic mutation or selection grant', async () => {
  const root = { workspaceId: 'ws', kind: 'primary' as const };
  const input = {
    workspaceId: root.workspaceId,
    action: 'create-pr' as const,
    review: { root, choice: { kind: 'saved' as const } },
  };
  const session = {
    preview: {
      ...nativeFixture.prepare,
      reviewPreparation: { ...nativeFixture.prepare.reviewPreparation, root },
      root,
      expiresAfterMs: 300000 as const,
    },
    onRetired: vi.fn(() => vi.fn()),
    confirm: vi.fn(),
    reconcile: vi.fn(),
    release: vi.fn(async () => {}),
  };
  vi.mocked(prepareBackendNativeReview).mockResolvedValueOnce(session as never);
  mockedRequest.mockClear();
  const opened = await new LiveWorkspacesClient().beginNativeReview(
    { root, attemptId: 'original', admission: 'A', hostContext: 'A' },
    input,
    vi.fn(),
  );
  expect(prepareBackendNativeReview).toHaveBeenCalledWith(input);
  expect(mockedRequest).not.toHaveBeenCalled();
  await opened.release();
  expect(session.release).toHaveBeenCalledOnce();
});

it('forwards a companion only through its original Live session without a second backend preparation', async () => {
  const root = { workspaceId: 'ws', kind: 'primary' as const };
  const child: NativeReviewSession = {
    preview: NativeReviewPreparedViewSchema.parse({
      ...nativeFixture.prepare,
      root,
      expiresAfterMs: 300000,
    }),
    onRetired: vi.fn(() => vi.fn()),
    confirm: vi.fn(),
    reconcile: vi.fn(),
    release: vi.fn(async () => {}),
  };
  const parent: NativeReviewSession = {
    ...child,
    prepareCompanion: vi.fn(async () => child),
    release: vi.fn(async () => {}),
  };
  vi.mocked(prepareBackendNativeReview).mockClear().mockResolvedValueOnce(parent);
  mockedRequest.mockClear();
  const opened = await new LiveWorkspacesClient().beginNativeReview(
    { root, attemptId: 'marked', admission: 'member', hostContext: 'host-A' },
    {
      workspaceId: 'ws',
      action: 'commit',
      review: {
        root,
        choice: { kind: 'saved' },
        targetBranch: 'trunk',
        companion: { kind: 'create-pr' },
      },
    },
    vi.fn(),
  );
  expect(await opened.prepareCompanion!()).toBe(child);
  expect(prepareBackendNativeReview).toHaveBeenCalledOnce();
  expect(parent.prepareCompanion).toHaveBeenCalledOnce();
  expect(mockedRequest).not.toHaveBeenCalled();
  await opened.release();
});
