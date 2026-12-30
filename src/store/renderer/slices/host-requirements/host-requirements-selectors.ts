/**
 * Host Requirements Selectors
 */

import { getItems } from '@themislib/themis/utils/collections/collection-utils';
import { isGitOptionalWithoutForge } from '$lib/components/workspace/initializer/plain-folder-create';
import { store } from '../../store';
import { selectCurrentConnectionIsCloud } from '../connections/connections-selectors';
import { selectIsOrchestratorBackend } from '../principal/principal-selectors';
import type { StoreState } from '../../types';

export const selectGitRequirement = store.createSelector((state) => state.hostRequirements.git);

export const selectNodeRequirement = store.createSelector((state) => state.hostRequirements.node);

/** Informational only — never part of the onboarding gate. */
export const selectGhRequirement = store.createSelector((state) => state.hostRequirements.gh);

export const selectHostRequirementsChecking = store.createSelector(
  (state) => state.hostRequirements.checking,
);

export const selectHostRequirementsHasCheckedOnce = store.createSelector(
  (state) => state.hostRequirements.hasCheckedOnce,
);

/**
 * Labs: with no forge connected Git is not needed to finish onboarding; it is
 * needed only when a git workspace is created. Reads raw state so a partial
 * store (tests, older daemons) keeps Git required.
 */
function gitOptional(state: StoreState): boolean {
  const gitlabFailed = state.gitlabAuth?.statusFailed === true;
  return isGitOptionalWithoutForge({
    labsEnabled: state.userPreferences?.labsPlainFolderWorkspacesEnabled === true,
    protocolVersion: state.daemonHealth?.stats?.protocolVersion,
    githubConnected: state.githubAuth?.isAuthenticated === true,
    githubSettled: state.githubAuth?.statusSettled === true,
    githubFailed: state.githubAuth?.statusFailed === true,
    gitlabConnected: state.gitlabAuth?.isConfigured === true,
    gitlabSettled: state.gitlabAuth?.statusReady === true || gitlabFailed,
    gitlabFailed,
  });
}

export const selectGitOptional = store.createSelector(gitOptional);

/**
 * Orchestrators and cloud tenants run workspaces and agents on attached
 * runners rather than on the head host, and refuse head tool probes
 * (`host.checkGit`, `host.checkNode`, `host.checkGh`, `host.toolAvailability`).
 * Reads raw connection state so partial stores in tests keep probes enabled.
 */
export const selectSkipsHeadToolChecks = store.createSelector(
  (state) =>
    selectIsOrchestratorBackend.select(state) ||
    (Boolean(state.connections?.windowBackendId) && selectCurrentConnectionIsCloud.select(state)),
);

/**
 * Node.js is needed only where providers run locally. Orchestrators and cloud
 * tenants run workspaces and agents on attached runners rather than on the head
 * host, so neither Node.js nor Git is required on the head there.
 */
export const selectNodeRequired = store.createSelector(
  (state) => !selectSkipsHeadToolChecks.select(state),
);

/** Terminal gate: head tool checks are skipped on orchestrators/cloud; otherwise node meets the minimum version AND git is available (unless optional). */
export const selectAllRequirementsMet = store.createSelector(
  (state) =>
    selectSkipsHeadToolChecks.select(state) ||
    ((state.hostRequirements.node.ok || !selectNodeRequired.select(state)) &&
      (state.hostRequirements.git.available || gitOptional(state))),
);

export const selectProviderCliRequirements = store.createSelector((state) => {
  const result = state.hostRequirements.providerCli;
  return result ? { context: result.context, warnings: getItems(result.warnings) } : undefined;
});
