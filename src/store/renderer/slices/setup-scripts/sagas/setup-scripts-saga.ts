import { buffers } from 'redux-saga';
import { actionChannel, call, put, take } from 'typed-redux-saga';
import { takeLatestFromSelector, type SelectorChannelPayload } from '@themislib/themis/saga';

import { appClient } from '$lib/client';
import { createLogger } from '$lib/utils/client-logger';
import { normalizePath } from '$lib/utils/path-utils';
import {
  SETUP_SCRIPT_BANNER_SETTINGS_PATH,
  withDismissedSetupScriptBannerRepoPath,
  type SetupScriptBannerBag,
} from '$features/setup-scripts/banner-state';
import { selectHostAdministrationContext } from '../../principal/principal-selectors';
import {
  dismissSetupScriptBannerForRepo,
  setupScriptBannerDismissPersisted,
} from '../setup-scripts-slice';

const logger = createLogger('SetupScriptsSaga');

async function readBannerStateBag(): Promise<SetupScriptBannerBag | null> {
  try {
    const setting = await appClient.settings.get(SETUP_SCRIPT_BANNER_SETTINGS_PATH);
    if (setting === null) return null;
    const value = setting.value;
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as SetupScriptBannerBag)
      : {};
  } catch (error) {
    logger.warn('Setup script banner state unavailable on daemon', { error });
    return null;
  }
}

function* persistDismissSetupScriptBannerWorker(
  action: ReturnType<typeof dismissSetupScriptBannerForRepo>,
  hostContext: string,
) {
  const rawPath = action.payload[0]?.trim();
  if (!rawPath) return;
  const repoPath = normalizePath(rawPath);
  if (!repoPath) return;
  if ((yield* selectHostAdministrationContext.effect()) !== hostContext) return;

  const bag = yield* call(readBannerStateBag);
  if (bag === null) return;
  if ((yield* selectHostAdministrationContext.effect()) !== hostContext) return;

  const updated = withDismissedSetupScriptBannerRepoPath(bag, repoPath);
  try {
    yield* call(
      [appClient.settings, appClient.settings.update],
      [{ path: SETUP_SCRIPT_BANNER_SETTINGS_PATH, value: updated }],
    );
    if ((yield* selectHostAdministrationContext.effect()) !== hostContext) return;
    yield* put(setupScriptBannerDismissPersisted(repoPath));
  } catch (error) {
    logger.warn('Failed to persist setup script banner dismissal', { repoPath, error });
  }
}

function* runSetupScriptsPersistenceForHost({
  payload: hostContext,
}: SelectorChannelPayload<string | null>) {
  if (!hostContext) return;
  const channel = yield* actionChannel(dismissSetupScriptBannerForRepo, buffers.expanding());
  try {
    while (true) {
      const action = yield* take(channel);
      yield* call(persistDismissSetupScriptBannerWorker, action, hostContext);
    }
  } finally {
    channel.close();
  }
}

export function* setupScriptsSaga() {
  yield* takeLatestFromSelector(selectHostAdministrationContext, runSetupScriptsPersistenceForHost);
}
