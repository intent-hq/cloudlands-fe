import { call, put, type SagaGenerator } from 'typed-redux-saga';

import { m } from '$shared/paraglide/messages.js';
import type { CreateWorkspaceRequest } from '$shared/types';
import { bootstrapNewWorkspaceLayout } from '../../panel-layout/panel-layout-slice';
import { workspaceClient } from '../utils/workspace.client';

export type WorkspaceCreateResult = Awaited<ReturnType<typeof workspaceClient.create>>;

export interface CreateWorkspaceOptions {
  /** Display title for the initial agent tab; falls back to `request.initialAgent?.name` or generic Agent. */
  agentTitle?: string;
}

/**
 * Create a workspace through the daemon and immediately seed its starting
 * panel layout so its Spec opens on first write instead of as an empty pane.
 */
export function* createWorkspaceWithLayout(
  request: CreateWorkspaceRequest,
  options?: CreateWorkspaceOptions,
): SagaGenerator<WorkspaceCreateResult> {
  const result = yield* call([workspaceClient, workspaceClient.create], request);
  const agentTitle =
    options?.agentTitle ?? request.initialAgent?.name ?? m.workspace_fileChanges_agent_label();
  if (result.ok) {
    yield* put(
      bootstrapNewWorkspaceLayout(
        result.data.workspace.id,
        result.data.initialAgent?.id ?? null,
        agentTitle,
        undefined,
        result.data.workspace.contextLinks ?? request.contextLinks ?? [],
      ),
    );
  } else if (result.errorCode === 'launch-failed' && result.launchFailure?.workspaceId) {
    // The workspace committed on the daemon while its first agent failed to launch;
    // seed the deferred-Spec layout with a pending initial agent until one starts.
    yield* put(
      bootstrapNewWorkspaceLayout(
        result.launchFailure.workspaceId,
        null,
        agentTitle,
        undefined,
        request.contextLinks ?? [],
      ),
    );
  }
  return result;
}
