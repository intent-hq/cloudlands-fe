import { all, call, fork, put, takeEvery, takeLeading } from 'typed-redux-saga';

import { providerCliRequirementsSaga } from './provider-cli-requirements-saga';
import { invoke } from '$lib/electron-bridge';
import { createLogger } from '$lib/utils/client-logger';
import { IPC_CHANNELS } from '$shared/ipc-registry';
import {
  selectHostRequirementsHasCheckedOnce,
  selectSkipsHeadToolChecks,
} from '../host-requirements-selectors';
import {
  checkHostRequirementsComplete,
  checkHostRequirementsRequested,
  checkHostRequirementsStarted,
  ensureHostRequirementsChecked,
  ghRequirementResolved,
  gitRequirementResolved,
  nodeRequirementResolved,
} from '../host-requirements-slice';

const logger = createLogger('HostRequirementsSaga');

interface CheckGitResponse {
  success: boolean;
  // `available:'unknown'` = transport failure (RPC timeout / daemon
  // unreachable); treated the same as unavailable by this gate.
  data?: { available: boolean | 'unknown'; version?: string };
}

interface CheckNodeResponse {
  success: boolean;
  data?: { available: boolean; versionOk: boolean; version?: string };
}

interface CheckGhResponse {
  success: boolean;
  data?: { available: boolean; version?: string };
}

function* checkGitRequirement() {
  try {
    const result: CheckGitResponse = yield* call(
      invoke<CheckGitResponse>,
      IPC_CHANNELS.SYSTEM.CHECK_GIT,
    );
    const data = result.success ? result.data : undefined;
    yield* put(gitRequirementResolved(data?.available === true, data?.version));
  } catch (error) {
    logger.error('Git requirement check failed', { error });
    yield* put(gitRequirementResolved(false));
  }
}

function* checkNodeRequirement() {
  try {
    const result: CheckNodeResponse = yield* call(
      invoke<CheckNodeResponse>,
      IPC_CHANNELS.SYSTEM.CHECK_NODE,
    );
    const data = result.success ? result.data : undefined;
    yield* put(nodeRequirementResolved(data?.versionOk === true, data?.version));
  } catch (error) {
    logger.error('Node requirement check failed', { error });
    yield* put(nodeRequirementResolved(false));
  }
}

function* checkGhRequirement() {
  try {
    const result: CheckGhResponse = yield* call(
      invoke<CheckGhResponse>,
      IPC_CHANNELS.SYSTEM.CHECK_GH,
    );
    const data = result.success ? result.data : undefined;
    yield* put(ghRequirementResolved(data?.available === true, data?.version));
  } catch (error) {
    logger.error('gh requirement check failed', { error });
    yield* put(ghRequirementResolved(false));
  }
}

function* runHostRequirementsCheck() {
  if (yield* selectSkipsHeadToolChecks.effect()) {
    yield* put(checkHostRequirementsComplete());
    return;
  }
  yield* put(checkHostRequirementsStarted());
  try {
    yield* all([call(checkGitRequirement), call(checkNodeRequirement), call(checkGhRequirement)]);
  } finally {
    yield* put(checkHostRequirementsComplete());
  }
}

function* ensureHostRequirementsWorker(_action: ReturnType<typeof ensureHostRequirementsChecked>) {
  const hasCheckedOnce = yield* selectHostRequirementsHasCheckedOnce.effect();
  if (!hasCheckedOnce) yield* put(checkHostRequirementsRequested());
}

function* checkHostRequirementsWorker(_action: ReturnType<typeof checkHostRequirementsRequested>) {
  yield* call(runHostRequirementsCheck);
}

export function* hostRequirementsSaga() {
  yield* fork(providerCliRequirementsSaga);
  yield* takeEvery(ensureHostRequirementsChecked, ensureHostRequirementsWorker);
  yield* takeLeading(checkHostRequirementsRequested, checkHostRequirementsWorker);
}
