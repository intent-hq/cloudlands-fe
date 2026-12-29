import {
  getPrincipalActionContext,
  getPrincipalConnectionContext,
  getPrincipalDraftProvenance,
} from './principal-context';
import { store } from '../../store';
import type { HostRole } from '$shared/types/principal';
import type { DaemonMode } from '$shared/types/connections';
import {
  selectCurrentConnection,
  selectCurrentConnectionIsCloud,
} from '../connections/connections-selectors';
import { selectLabsMultiplayerEnabled } from '../user-preferences/user-preferences-selectors';

export const selectPrincipalState = store.createSelector((state) => state.principal);

export const selectPrincipalConnectionContext = store.createSelector(getPrincipalConnectionContext);

export const selectPrincipalSnapshot = store.createSelector((state) => {
  const principal = state.principal;
  return principal?.status === 'ready' &&
    principal.context !== null &&
    principal.context === selectPrincipalConnectionContext.select(state)
    ? principal.snapshot
    : null;
});

/**
 * The connected backend's running mode (`client.hello` `server.daemonMode`),
 * or null while unknown (not read yet, omitted by an older daemon, or a value
 * this client does not know).
 */
export const selectBackendDaemonMode = store.createSelector(
  (state): DaemonMode | null => selectPrincipalSnapshot.select(state)?.daemonMode ?? null,
);

/**
 * The connected backend is an orchestrator: it never runs agents or provider
 * CLIs itself (PROTOCOL `methods/nodes.md` → "Orchestrator mode").
 */
export const selectIsOrchestratorBackend = store.createSelector(
  (state) => selectBackendDaemonMode.select(state) === 'orchestrator',
);

/**
 * True when the connected backend's checkout folder paths should stay hidden:
 * cloud tenants (even if `server.daemonMode` is omitted) and orchestrators,
 * falling back to the saved connection's `daemonMode` when `principal.snapshot`
 * transiently drops to `null` during a reconnect.
 */
export const selectHidesHostCheckoutPaths = store.createSelector((state) => {
  if (!state.connections) return selectBackendDaemonMode.select(state) === 'orchestrator';
  return (
    selectCurrentConnectionIsCloud.select(state) ||
    (selectBackendDaemonMode.select(state) ?? selectCurrentConnection.select(state)?.daemonMode) ===
      'orchestrator'
  );
});

/**
 * The connected daemon creates GitHub repositories and, with `gitlabCheckout`,
 * GitLab projects (`server.capabilities.repoCreate === 1`). Without it the
 * New Workspace forge entries offer Clone only.
 */
export const selectRepoCreateSupported = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.repoCreate === 1,
);

/**
 * The connected daemon records workspace lineage (`server.capabilities.workspaceLineage === 1`):
 * `Workspace.parentWorkspaceId` and `workspace.create { parentWorkspaceId }`. Without it the
 * client hides "New workspace from this" and the Related section and sends no parent.
 */
export const selectWorkspaceLineageSupported = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.workspaceLineage === 1,
);

/**
 * The connected daemon supports single-RPC workspace creation
 * (`server.capabilities.workspaceCreateAtomic === 1`): `initialAgent.attachments`,
 * `importSession`, `prNumber`, `pullSourceBranch`, and `launch-failed` inline `workspace`.
 */
export const selectWorkspaceCreateAtomicSupported = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.workspaceCreateAtomic === 1,
);

/**
 * Only the connected daemon can stamp `lineage_message` sender metadata
 * (`server.capabilities.lineageSenderVerified === 1`). Without it the chat shows such rows
 * as plain agent messages, with no sender workspace or cross-workspace link.
 */
export const selectLineageSenderVerified = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.lineageSenderVerified === 1,
);

/** True when the connected daemon manages app-wide Agent Plugins (PROTOCOL §5.57). */
export const selectAgentPluginsSupported = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.agentPlugins === 1,
);

/**
 * True when the connected daemon serves capped `agent.getMessageBlock` pages
 * and accepts image block references in `agent.editAndRegenerate`
 * (`server.capabilities.messageBlockPages === 1`, PROTOCOL §5.5). False while
 * the principal snapshot is not ready, so callers keep the older behaviour.
 */
export const selectMessageBlockPagesSupported = store.createSelector(
  (state) => selectPrincipalSnapshot.select(state)?.capabilities.messageBlockPages === 1,
);

/** Truth about the connected host, independent of saved sessions, profiles, repos and labs. */
export const selectHostRole = store.createSelector((state): HostRole | null => {
  const snapshot = selectPrincipalSnapshot.select(state);
  if (!snapshot) return null;
  return snapshot.capabilities.hostMembership
    ? (snapshot.principal.hostRole ?? null)
    : snapshot.principal.isAdministrator
      ? 'owner'
      : 'guest';
});

export const selectCanAdministerHost = store.createSelector(
  (state) => selectHostRole.select(state) === 'owner',
);

export const selectPrincipalRevoked = store.createSelector(
  (state) =>
    state.principal?.status === 'revoked' &&
    state.principal.context !== null &&
    state.principal.context === selectPrincipalConnectionContext.select(state),
);

/** A confirmed denial can redirect; loading or malformed authority must preserve intent. */
export const selectHostAdministrationDenied = store.createSelector((state) => {
  const role = selectHostRole.select(state);
  return role === 'member' || role === 'guest' || selectPrincipalRevoked.select(state);
});

/** Owner-only reads are bound to the current admitted connection. */
export const selectHostAdministrationContext = store.createSelector((state) =>
  selectCanAdministerHost.select(state) ? selectPrincipalConnectionContext.select(state) : null,
);

export const selectCanCreateWorkspace = store.createSelector((state) => {
  const role = selectHostRole.select(state);
  return role === 'owner' || role === 'member';
});

/** Visibility only. Re-enabling Multiplayer requires a fresh read, without changing the person's role. */
export const selectCollaborationReady = store.createSelector(
  (state) =>
    selectLabsMultiplayerEnabled.select(state) === true &&
    !!selectPrincipalSnapshot.select(state) &&
    state.principal.refreshedPresentationVersion === state.principal.presentationVersion,
);

export const selectCollaborationCapabilities = store.createSelector((state) => {
  const ready = selectCollaborationReady.select(state);
  const capabilities = selectPrincipalSnapshot.select(state)?.capabilities;
  return {
    hostMembership: ready && capabilities?.hostMembership === true,
    manageHostMembers:
      ready && capabilities?.hostMembership === true && selectCanAdministerHost.select(state),
    personalPairing: ready && capabilities?.personalPairing === true,
    authenticatedDevices: ready && capabilities?.authenticatedDevices === true,
    collaborationIdentity: ready && capabilities?.collaborationIdentity === true,
  };
});

/** A menu or async action belongs to one admitted principal and presentation lifetime. */
export const selectPrincipalActionContext = store.createSelector(getPrincipalActionContext);

/** Stable backend + principal provenance for retained draft presentation. */
export const selectPrincipalDraftProvenance = store.createSelector(getPrincipalDraftProvenance);

/** Owner single-user creation stays ordinary; members must enable and refresh Multiplayer. */
export const selectWorkspaceCreationVisible = store.createSelector(
  (state) =>
    selectCanCreateWorkspace.select(state) &&
    (selectCanAdministerHost.select(state) || selectCollaborationReady.select(state)),
);

/**
 * The connected daemon supports the conversation goal contract
 * (`client.hello` `server.capabilities.conversationGoal: 1`): `/goal` sends
 * with `interpretCommands`, `agent.setGoal`, the `goal` session field and
 * `goal_command` notice rows. Without it no goal UI is shown and `/goal …`
 * is sent as plain text.
 */
export const selectConversationGoalSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.conversationGoal === 1,
);

/**
 * The connected daemon supports agent steer
 * (`client.hello` `server.capabilities.agentSteer: 1`): `priority: "steer"`,
 * `agent.sendQueuedMessageNow { mode: "steer" }` and `AgentLite.steerable`.
 * Missing or malformed values show no Steer action.
 */
export const selectAgentSteerSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.agentSteer === 1,
);

/**
 * The connected daemon serves the resume-cost compaction contract
 * (`client.hello` `server.capabilities.agentCompact: 1`): persisted
 * `contextUsage.cacheExpiresAt`, `compactable` and `agent.compact`. Without it
 * no resume prompt and no Compact first are shown.
 */
export const selectAgentCompactSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.agentCompact === 1,
);

/**
 * The connected daemon serves `agent.handOff`
 * (`client.hello` `server.capabilities.agentHandOff: 1`). Without it the
 * resume prompt offers no Hand off.
 */
export const selectAgentHandOffSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.agentHandOff === 1,
);

/**
 * The connected daemon runs local Whisper transcription
 * (`server.capabilities.localWhisper === 1`): the `whisper` voice provider
 * and `voice.whisperModels.*`. False while the principal snapshot is not
 * ready and on older daemons, which hide the option entirely.
 */
export const selectLocalWhisperSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.localWhisper === 1,
);

/**
 * The connected daemon lets workspace guests open, sync and mirror browser
 * tabs (exact `server.capabilities.guestBrowserTabs === 1`). False while the
 * principal snapshot is not ready and on older daemons, where browser tabs
 * stay owner-only.
 */
export const selectGuestBrowserTabsSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.guestBrowserTabs === 1,
);

/**
 * The connected daemon serves daemon-side condensed timeline pagination
 * (`server.capabilities.condensedTimeline === 1`, PROTOCOL §5.5 / §7.1):
 * `agent.getCondensedTimeline`, `agent.getCondensedGroup`, and
 * `chat.subscribe { timeline: "condensed" }`. False while the principal
 * snapshot is not ready and on older daemons, which keep client-side
 * condensed projection over `agent.getConversation`.
 */
export const selectCondensedTimelineSupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.condensedTimeline === 1,
);

/**
 * The connected daemon retries a remote agent's failed setup
 * (`server.capabilities.remoteSetupRetry === 1`, `agent.retrySetup`). False
 * while the principal snapshot is not ready.
 */
const selectRemoteSetupRetrySupported = store.createSelector(
  (state): boolean => selectPrincipalSnapshot.select(state)?.capabilities.remoteSetupRetry === 1,
);

/**
 * The current user may retry a remote agent's failed setup: the daemon
 * advertises it and the user owns the host (`agent.retrySetup` refuses
 * members and guests with `-32003`).
 */
export const selectCanRetryRemoteSetup = store.createSelector(
  (state): boolean =>
    selectRemoteSetupRetrySupported.select(state) && selectCanAdministerHost.select(state),
);
