import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSaga } from 'redux-saga';

import { m } from '$shared/paraglide/messages.js';
import type { ContextLink, CreateWorkspaceRequest, Workspace, WorkspaceId } from '$shared/types';
import { bootstrapNewWorkspaceLayout } from '../../panel-layout/panel-layout-slice';
import { workspaceClient } from '../utils/workspace.client';
import {
  createWorkspaceWithLayout,
  type CreateWorkspaceOptions,
  type WorkspaceCreateResult,
} from './create-workspace-saga';

const contextLink: ContextLink = {
  kind: 'issue',
  url: 'https://github.com/intent-hq/intent/issues/42',
  owner: 'intent-hq',
  repo: 'intent',
  number: 42,
};

function makeWorkspace(overrides: Partial<Workspace> = {}): Workspace {
  return {
    id: 'ws-1' as WorkspaceId,
    name: 'Work',
    title: 'Work',
    path: '/wt/ws-1',
    repositoryPath: '/repo',
    worktreePath: '/wt/ws-1',
    branch: 'main',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  } as Workspace;
}

function makeRequest(overrides: Partial<CreateWorkspaceRequest> = {}): CreateWorkspaceRequest {
  return {
    title: 'Work',
    repositoryPath: '/repo',
    baseRef: 'main',
    ...overrides,
  };
}

async function runCreate(request: CreateWorkspaceRequest, options?: CreateWorkspaceOptions) {
  const dispatched: Array<ReturnType<typeof bootstrapNewWorkspaceLayout>> = [];
  const task = runSaga(
    {
      dispatch: (action) => {
        dispatched.push(action as ReturnType<typeof bootstrapNewWorkspaceLayout>);
        return action;
      },
      getState: () => ({}),
    },
    createWorkspaceWithLayout,
    request,
    options,
  );
  const result = (await task.toPromise()) as WorkspaceCreateResult;
  return { result, dispatched };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createWorkspaceWithLayout', () => {
  it('creates the workspace and bootstraps its layout with the returned initial agent and context links', async () => {
    const workspace = makeWorkspace({ contextLinks: [contextLink] });
    const createResult: WorkspaceCreateResult = {
      ok: true,
      data: { workspace, initialAgent: { id: 'agent-1' } },
    };
    const createSpy = vi.spyOn(workspaceClient, 'create').mockResolvedValue(createResult);
    const request = makeRequest({ initialAgent: { name: 'Coordinator', prompt: 'Go' } });

    const { result, dispatched } = await runCreate(request);

    expect(createSpy).toHaveBeenCalledExactlyOnceWith(request);
    expect(result).toBe(createResult);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      type: bootstrapNewWorkspaceLayout.type,
      payload: {
        wsId: 'ws-1',
        initialAgentId: 'agent-1',
        initialAgentTitle: 'Coordinator',
        contextLinkTabs: [expect.objectContaining({ link: contextLink })],
      },
    });
  });

  it('prefers options.agentTitle and falls back to request.contextLinks and the generic Agent label', async () => {
    const workspace = makeWorkspace({ contextLinks: undefined });
    vi.spyOn(workspaceClient, 'create')
      .mockResolvedValueOnce({ ok: true, data: { workspace } })
      .mockResolvedValueOnce({ ok: true, data: { workspace } });

    const withOverride = await runCreate(makeRequest({ contextLinks: [contextLink] }), {
      agentTitle: 'Imported Session',
    });
    expect(withOverride.dispatched[0]).toMatchObject({
      type: bootstrapNewWorkspaceLayout.type,
      payload: {
        wsId: 'ws-1',
        initialAgentId: null,
        initialAgentTitle: 'Imported Session',
        contextLinkTabs: [expect.objectContaining({ link: contextLink })],
      },
    });

    const withFallback = await runCreate(makeRequest());
    expect(withFallback.dispatched[0]).toMatchObject({
      type: bootstrapNewWorkspaceLayout.type,
      payload: {
        wsId: 'ws-1',
        initialAgentId: null,
        initialAgentTitle: m.workspace_fileChanges_agent_label(),
        contextLinkTabs: [],
      },
    });
  });

  it('bootstraps a pending-agent layout when the workspace committed but initial agent launch failed', async () => {
    const createResult: WorkspaceCreateResult = {
      ok: false,
      error: 'initial agent launch failed',
      errorCode: 'launch-failed',
      launchFailure: {
        workspaceId: 'ws-kept',
        agentId: 'agent-kept',
        cause: 'Mac mini went offline',
      },
    };
    vi.spyOn(workspaceClient, 'create').mockResolvedValue(createResult);

    const { result, dispatched } = await runCreate(
      makeRequest({
        initialAgent: { name: 'Developer', prompt: 'Go' },
        contextLinks: [contextLink],
      }),
    );

    expect(result).toBe(createResult);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      type: bootstrapNewWorkspaceLayout.type,
      payload: {
        wsId: 'ws-kept',
        initialAgentId: null,
        initialAgentTitle: 'Developer',
        contextLinkTabs: [expect.objectContaining({ link: contextLink })],
      },
    });
  });

  it('does not bootstrap when launch-failed carries no workspaceId or on ordinary create failures', async () => {
    vi.spyOn(workspaceClient, 'create')
      .mockResolvedValueOnce({
        ok: false,
        error: 'provider exited',
        errorCode: 'launch-failed',
      })
      .mockResolvedValueOnce({
        ok: false,
        error: 'cannot resolve base ref',
        errorCode: 'base-ref-unresolvable',
      });

    const launchBare = await runCreate(makeRequest());
    expect(launchBare.dispatched).toEqual([]);

    const ordinaryFailure = await runCreate(makeRequest());
    expect(ordinaryFailure.dispatched).toEqual([]);
  });
});
