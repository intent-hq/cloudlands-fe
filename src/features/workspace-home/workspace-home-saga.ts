/**
 * Workspace homes sagas (PROTOCOL `methods/nodes.md` → "Moving the home",
 * "Detached workspaces").
 *
 * - Move home: `workspace.setHome { workspaceId, to }`; the served moving
 *   home lands on the entity at once, and the move's end arrives as
 *   `workspace:updated { changes: { home } }`. A refusal keeps the dialog open
 *   with its reason.
 * - Setup output: while the home's output log is open, read it from the
 *   workspace's detail read (`workspace.get`, nodes.md "Opening the home");
 *   rows and events carry no output. The latest request wins.
 */
import {
  all,
  call,
  put,
  takeEvery,
  takeLatest,
  takeLeading,
  type SagaGenerator,
} from 'typed-redux-saga';

import { appClient } from '$lib/client';
import { createLogger } from '$lib/utils/client-logger';
import { selectWorkspaceById } from '$store/renderer/slices/workspace/workspace-selectors';
import {
  bulkUpdateWorkspaceEntities,
  updateWorkspaceEntity,
} from '$store/renderer/slices/workspace/workspace-slice';
import type { Workspace } from '$shared/types';
import type { WorkspaceHome } from '$shared/types/workspace-home';
import { setHomeErrorCode } from './workspace-home';
import {
  homeSetupOutputLoaded,
  homeSetupOutputRequested,
  homeSetupOutputUnavailable,
  moveHomeRequested,
  moveHomeSettled,
} from './workspace-home-slice';

const logger = createLogger('WorkspaceHomeSaga');

/**
 * Keep a served home unless the stored one is newer: a reply can land after
 * the `workspace:updated` event of a later change (a fast move finishing
 * before its `setHome` reply is handled), and must not roll it back.
 */
function* applyHome(workspaceId: string, home: WorkspaceHome | undefined): SagaGenerator<void> {
  const current = (yield* selectWorkspaceById.effect(workspaceId))?.home;
  if (current && home && Date.parse(current.since) > Date.parse(home.since)) return;
  yield* put(bulkUpdateWorkspaceEntities([updateWorkspaceEntity(workspaceId, { home })]));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function* moveHome(action: ReturnType<typeof moveHomeRequested>): SagaGenerator<void> {
  const [workspaceId, to] = action.payload;
  try {
    const home = yield* call([appClient.workspaces, appClient.workspaces.setHome], workspaceId, to);
    yield* call(applyHome, workspaceId, home);
    yield* put(moveHomeSettled(workspaceId, null));
  } catch (error) {
    const code = setHomeErrorCode(error);
    logger.warn('workspace.setHome failed', { workspaceId, code, error: errorMessage(error) });
    yield* put(moveHomeSettled(workspaceId, { code, message: errorMessage(error) }));
    // Another client started a move: show its moving state.
    if (code === 'home-moving') yield* call(rereadHome, workspaceId);
  }
}

/** Re-read `workspace.get` and keep its home as served (absent clears it). */
function* rereadHome(workspaceId: string): SagaGenerator<Workspace | null> {
  try {
    const served = yield* call([appClient.workspaces, appClient.workspaces.get], workspaceId);
    // An authoritative read: a workspace served without `home` has none.
    if (served) yield* call(applyHome, workspaceId, served.home);
    return served;
  } catch (error) {
    logger.warn('workspace.get after a home change failed', {
      workspaceId,
      error: errorMessage(error),
    });
    return null;
  }
}

function* readSetupOutput(
  action: ReturnType<typeof homeSetupOutputRequested>,
): SagaGenerator<void> {
  const [workspaceId] = action.payload;
  try {
    const served = yield* call([appClient.workspaces, appClient.workspaces.get], workspaceId);
    const home = served?.home;
    if (!home) return;
    yield* put(
      homeSetupOutputLoaded(workspaceId, {
        homeId: home.homeId,
        text: home.setup?.output,
        truncated: home.setup?.outputTruncated === true,
      }),
    );
  } catch (error) {
    logger.warn('could not read the home setup output', { workspaceId, error });
    // Never show the previous read as current.
    yield* put(homeSetupOutputUnavailable(workspaceId));
  }
}

export function* workspaceHomeSaga(): SagaGenerator<void> {
  yield* all([
    takeLeading(moveHomeRequested, moveHome),
    takeLatest(homeSetupOutputRequested, readSetupOutput),
  ]);
}
