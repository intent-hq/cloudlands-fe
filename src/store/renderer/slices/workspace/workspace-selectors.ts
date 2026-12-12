import { monitorUrl, monitorChipLabel } from '$lib/utils/review-monitor-presentation';
import { store } from '../../store';
import {
  PullRequestStatus,
  type EnvironmentConfig,
  type PullRequestInfo,
  type Workspace,
} from '$shared/types';
import { CHIEF_WORKSPACE_ID, ROOT_WORKSPACE_ID } from '$shared/types/branded-ids';
import { getItem, getItems } from '@themislib/themis/utils/collections/collection-utils';
import { getActiveBackendId } from '../../utils/backend-storage-namespace';
import { selectIsNewlyCreatedWorkspace } from '../workspace-agents/workspace-agents-selectors';
import {
  selectCurrentStagedWorkingChanges,
  selectCurrentUnstagedWorkingChanges,
  selectFileTrackingCommits,
} from '../changes/changes-selectors';
import { selectGitStatus } from '../git/git-selectors';
import { selectIsDaemonLocal } from '../daemon-health/daemon-health-selectors';
import { selectActiveReviewMonitors } from '../pr-monitor/pr-monitor-selectors';
import {
  selectCanAdministerHost,
  selectCollaborationReady,
  selectHostRole,
  selectPrincipalSnapshot,
  selectPrincipalRevoked,
  selectPrincipalActionContext,
  selectGuestBrowserTabsSupported,
} from '../principal/principal-selectors';
import type {
  WorkflowStage,
  WorkspaceActivePrStatus,
  WorkspaceActivePrSummary,
  WorkspaceProgressAction,
  WorkspaceProgressInput,
} from './workspace-types';
import {
  canManageWorkspace,
  workspaceManagementDenied,
  workspaceManagementVisible,
  workspaceParticipationContext,
  workspacePermissionContext,
  type WorkspaceAuthority,
} from './workspace-authority';
import { m } from '$shared/paraglide/messages.js';
import { formatInteger } from '$lib/i18n/format';
import { getPrChipLabel } from '$lib/utils/pr-chip-label';
import { isPlainFolderWorkspace } from '$lib/utils/plain-folder-workspace';

/** Workspace entity changes observed by independent UI projections. */
export const selectWorkspaceEntities = store.createSelector((state) => state.workspace.workspaces);

// Recomputed only when the workspace collection changes.
let titlesSource: unknown;
let titlesById: Record<string, string> = {};

/** Workspace titles keyed by id, for views that label rows by workspace id. */
export const selectWorkspaceTitlesById = store.createSelector<[], Record<string, string>>(
  (state) => {
    if (state.workspace.workspaces !== titlesSource) {
      titlesSource = state.workspace.workspaces;
      titlesById = Object.fromEntries(
        getItems(state.workspace.workspaces).map((workspace) => [workspace.id, workspace.title]),
      );
    }
    return titlesById;
  },
);

export const selectWorkspaceHasLoaded = store.createSelector((state) => {
  return state.workspace.hasLoaded;
});

/**
 * True once a workspace list load has completed for the given backend.
 * `hasLoaded` alone is global and survives a backend switch, so consumers
 * acting on the loaded list (e.g. first-open layout seeding) must also
 * require the `loadedBackendId` stamp to match.
 */
export const selectWorkspaceListLoadedForBackend = store.createSelector<
  [backendId: string],
  boolean
>((state, backendId) => {
  if (!state.workspace.hasLoaded || state.workspace.loadedBackendId !== backendId) return false;
  const context = selectPrincipalActionContext.select(state);
  if (
    state.workspace.capabilityContext != null ||
    selectPrincipalSnapshot.select(state)?.capabilities.hostMembership
  ) {
    return context !== null && context === state.workspace.capabilityContext;
  }
  return true;
});

/** Structural rows/tabs may survive reconnect; their capability projection may not. */
const selectWorkspaceCapabilitiesReady = store.createSelector((state) => {
  const context = selectPrincipalActionContext.select(state);
  return (
    context !== null &&
    state.workspace.capabilityContext === context &&
    selectWorkspaceListLoadedForBackend.select(state, state.connections.windowBackendId)
  );
});

/**
 * The list was read under this admitted subscription. Events from that
 * subscription keep it current, so another full read adds nothing.
 */
export const selectWorkspaceListCurrentForAdmission = store.createSelector<
  [context: string | null],
  boolean
>(
  (state, context) =>
    context !== null &&
    state.workspace.hasLoaded &&
    state.workspace.loadedBackendId === getActiveBackendId(state) &&
    state.workspace.capabilityContext === context,
);

export const selectWorkspaceIsCreating = store.createSelector((state) => {
  return state.workspace.isCreating;
});

export const selectWorkspacePendingDeletions = store.createSelector<[], Record<string, boolean>>(
  (state) => {
    return state.workspace.pendingDeletions;
  },
);

export const selectWorkspacePendingCreations = store.createSelector((state) => {
  return state.workspace.pendingCreations;
});

export const selectWorkspacesSortedByRecency = store.createSelector<
  [workspaces: Workspace[]],
  Workspace[]
>((state, workspaces) => {
  return [...workspaces].sort((a, b) => {
    const aTime = state.workspace.recency.lastViewedAt[a.id] ?? 0;
    const bTime = state.workspace.recency.lastViewedAt[b.id] ?? 0;

    if (aTime && bTime) {
      return bTime - aTime;
    }

    if (aTime) return -1;
    if (bTime) return 1;
    return 0;
  });
});

// ---------------------------------------------------------------------------
// Workspace entity selectors
// ---------------------------------------------------------------------------

/**
 * Select a workspace entity by ID from Redux.
 * Returns undefined if not stored yet.
 */
export const selectWorkspaceById = store.createSelector<[wsId: string], Workspace | undefined>(
  (state, wsId) => {
    return getItem(state.workspace.workspaces, wsId as Workspace['id']);
  },
);

/** Plain-folder workspace (no git): every git surface hides. See `isPlainFolderWorkspace`. */
export const selectIsPlainFolderWorkspace = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => isPlainFolderWorkspace(selectWorkspaceById.select(state, wsId)),
);

/**
 * Whether the stored row has been hydrated from `workspace.get` (slim
 * `workspace.list` rows omit the detail-only fields — see
 * `WorkspaceState.detailHydrated`).
 */
export const selectWorkspaceDetailHydrated = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => state.workspace.detailHydrated[wsId] === true,
);

/**
 * Whether the stored `pullRequests` pool is the capped `workspace.list`
 * projection (PROTOCOL §5.1 `pullRequestsTotal`); readers needing every PR
 * hydrate the full pool via `workspace.get`.
 */
export function isWorkspacePullRequestPoolTruncated(workspace: Workspace | undefined): boolean {
  return (
    workspace?.pullRequestsTotal !== undefined &&
    workspace.pullRequestsTotal > (workspace.pullRequests?.length ?? 0)
  );
}

export const selectWorkspaceEnvironmentConfig = store.createSelector<
  [wsId: string],
  EnvironmentConfig | undefined
>((state, wsId) => selectWorkspaceById.select(state, wsId)?.environmentConfig);

/**
 * True when a workspace's files live on THIS machine (monorepo#2171).
 *
 * Two distinct localities must both hold:
 * - Daemon locality (`selectIsDaemonLocal`): the daemon host is the user's
 *   machine.
 * - Workspace locality: the workspace's checkout lives on the daemon host —
 *   i.e. it is not a remote (SSH) environment
 *   (`environmentConfig?.type !== 'remote'`, legacy `isRemote !== true`).
 *
 * Gates host-shell affordances that act on workspace file paths (reveal in
 * file manager, download, editor opens): a remote workspace on a LOCAL daemon
 * has no files on the local desktop, so those actions must be hidden.
 *
 * A missing workspace entity is treated as local, matching the optimistic
 * daemon-locality default — remote workspaces always carry
 * `environmentConfig`, so the entity resolves to remote as soon as it is
 * hydrated.
 */
export const selectIsWorkspaceHostLocal = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => {
    if (!selectIsDaemonLocal.select(state)) return false;
    const workspace = selectWorkspaceById.select(state, wsId);
    if (!workspace) return true;
    return workspace.environmentConfig?.type !== 'remote' && workspace.isRemote !== true;
  },
);

/**
 * True when the daemon marked the workspace as waiting on external conditions
 * (`workspace.waiting`, PROTOCOL §5.1 — active hooks / PR monitors / watched
 * agents). Absent reads as false: older daemons never send the field.
 */
export const selectWorkspaceIsWaiting = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceById.select(state, wsId)?.waiting === true,
);

/** Primary selection uses the transport host-member gate, independently of Labs. */
export const selectCanSetWorkspacePrimaryClient = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => {
    if (wsId === CHIEF_WORKSPACE_ID || wsId === ROOT_WORKSPACE_ID) return false;
    const snapshot = selectPrincipalSnapshot.select(state);
    const role = selectHostRole.select(state);
    const workspace = selectWorkspaceById.select(state, wsId);
    if (!snapshot || !role || !workspace) return false;
    if (snapshot.capabilities.hostMembership && !selectWorkspaceCapabilitiesReady.select(state))
      return false;
    return role === 'owner' || role === 'member';
  },
);

/** Principal facts shared by every per-workspace authority rule (see `workspace-authority`). */
export const selectWorkspaceAuthority = store.createSelector((state): WorkspaceAuthority => {
  const snapshot = selectPrincipalSnapshot.select(state);
  const hostMembership = snapshot?.capabilities.hostMembership === true;
  return {
    snapshotReady: !!snapshot,
    hostMembership,
    role: selectHostRole.select(state),
    revoked: selectPrincipalRevoked.select(state),
    canAdministerHost: selectCanAdministerHost.select(state),
    collaborationReady: selectCollaborationReady.select(state),
    capabilitiesReady: hostMembership && selectWorkspaceCapabilitiesReady.select(state),
    actionContext: selectPrincipalActionContext.select(state),
  };
});

export const selectCanManageWorkspace = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    canManageWorkspace(selectWorkspaceAuthority.select(state), wsId, () =>
      selectWorkspaceById.select(state, wsId),
    ),
);

export const selectWorkspaceManagementDenied = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    workspaceManagementDenied(selectWorkspaceAuthority.select(state), wsId, () =>
      selectWorkspaceById.select(state, wsId),
    ),
);

const selectWorkspaceManagementVisible = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    workspaceManagementVisible(selectWorkspaceAuthority.select(state), wsId, () =>
      selectWorkspaceById.select(state, wsId),
    ),
);

/** Compatibility name for existing workspace-management consumers. */
export const selectIsWorkspaceCollaborator = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceActionContext.select(state, wsId) === null,
);

/**
 * The current user may open and drive browser tabs in this workspace: owners
 * always; collaborators only when the daemon advertises `guestBrowserTabs: 1`.
 */
export const selectCanUseWorkspaceBrowser = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    !selectIsWorkspaceCollaborator.select(state, wsId) ||
    selectGuestBrowserTabsSupported.select(state),
);

export const selectHidesOwnerWorkspaceActions = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceActionContext.select(state, wsId) === null,
);

/** Actual ownership stays distinct from management; members remain collaborators. */
export const selectIsWorkspaceOwner = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    !!selectPrincipalSnapshot.select(state) &&
    selectWorkspaceById.select(state, wsId)?.myRole === 'owner',
);

export const selectCanShareWorkspace = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    selectCollaborationReady.select(state) &&
    selectCanManageWorkspace.select(state, wsId) &&
    (selectPrincipalSnapshot.select(state)?.capabilities.hostMembership === true ||
      selectIsWorkspaceOwner.select(state, wsId)),
);

export const selectHidesAgentLifecycleActions = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceActionContext.select(state, wsId) === null,
);

/** Existing host-administration gate. Workspace creation uses selectCanCreateWorkspace. */
export const selectIsCollaboratorOnlyClient = store.createSelector(
  (state) => !selectCanAdministerHost.select(state),
);

/** The raw workspace slice, for sagas that apply reducer-side checks. */
export const selectWorkspaceSliceState = store.createSelector((state) => state.workspace);

export const selectWorkspaceItems = store.createSelector<[], Workspace[]>((state) => {
  return getItems(state.workspace.workspaces).filter(
    (workspace) => workspace.id !== CHIEF_WORKSPACE_ID,
  );
});

/**
 * True when the loaded workspace list belongs to this window's backend and
 * has at least one workspace. Rows from a previous backend never count.
 */
export const selectWindowBackendListedWorkspaces = store.createSelector(
  (state) =>
    state.connections?.hasReceivedList === true &&
    state.workspace.loadedBackendId === state.connections.windowBackendId &&
    selectWorkspaceItems.select(state).length > 0,
);

export const selectWorkspaceIsEmpty = store.createSelector((state) => {
  return state.workspace.workspaces.ids.length === 0;
});

// ---------------------------------------------------------------------------
// Sidebar-specific selectors (stable references for template props)
// ---------------------------------------------------------------------------

/**
 * Returns the active pull request for a workspace, or null if none exists.
 * Uses createSelector's built-in caching so the same reference is
 * returned when the underlying data hasn't changed.
 */
export const selectWorkspaceActivePullRequest = store.createSelector<
  [wsId: string],
  PullRequestInfo | null
>((state, wsId) => {
  const workspace = getItem(state.workspace.workspaces, wsId as Workspace['id']);
  return workspace?.activePullRequest ?? null;
});

/**
 * Returns whether this is a brand-new workspace session (no changes, no commits,
 * viewing the spec). Evaluates to a primitive boolean so it won't cause
 * re-render cycles.
 */
export const selectIsNewWorkspaceSession = store.createSelector<
  [wsId: string, selectedNoteId: string | null],
  boolean
>((state, wsId, selectedNoteId) => {
  const isNewlyCreated = selectIsNewlyCreatedWorkspace.select(state, wsId);
  const staged = selectCurrentStagedWorkingChanges.select(state, wsId);
  const unstaged = selectCurrentUnstagedWorkingChanges.select(state, wsId);
  const commits = selectFileTrackingCommits.select(state, wsId) ?? [];
  const gitStatus = selectGitStatus.select(state, wsId);
  return !!(
    isNewlyCreated &&
    selectedNoteId === 'spec' &&
    !staged.length &&
    !unstaged.length &&
    !commits.length &&
    !gitStatus?.files.length
  );
});

// ---------------------------------------------------------------------------
// Workspace progress card selectors
//
// Single source of truth for the sidebar progress card's workflow stage and
// action descriptors. PR identity is read AUTHORITATIVELY from the slice
// (activePullRequest), with `resolvePrUrl` as the one fallback to git status.
// ---------------------------------------------------------------------------

/**
 * Resolve the PR url from the authoritative active PR (slice) with a fallback
 * to the lagging `gitStatus.existingPR` snapshot.
 */
function resolvePrUrl(
  activePR: PullRequestInfo | undefined,
  input: WorkspaceProgressInput,
): string | undefined {
  return activePR?.url ?? input.gitStatus?.existingPR?.htmlUrl;
}

/** Normalize a branch-linked PR's status, honoring the draft flag. */
function activePrStatus(pr: PullRequestInfo): WorkspaceActivePrStatus {
  if (pr.isDraft || pr.status === PullRequestStatus.Draft) return 'draft';
  if (pr.status === PullRequestStatus.Open) return 'open';
  if (pr.status === PullRequestStatus.Merged) return 'merged';
  if (pr.status === PullRequestStatus.Closed) return 'closed';
  return 'unknown';
}

/** Normalize a monitor snapshot's raw `state` string. */
function monitorPrStatus(state: string, isDraft: boolean | null): WorkspaceActivePrStatus {
  if (isDraft) return 'draft';
  const normalized = state.toLowerCase();
  if (normalized === 'open' || normalized === 'merged' || normalized === 'closed') {
    return normalized;
  }
  if (normalized === 'draft') return 'draft';
  return 'unknown';
}

/** Assemble the summary's derived action label/tooltip from the PR identity. */
function buildActivePrSummary(args: {
  number: number;
  url: string;
  repo: string | undefined;
  chipLabel: string;
  title: string | undefined;
  status: WorkspaceActivePrStatus;
  mergeRequest?: boolean;
}): WorkspaceActivePrSummary {
  const { number, url, repo, chipLabel, title, status, mergeRequest } = args;
  const formattedNumber = formatInteger(number);
  // i18n-ignore (org/repo#number identifier and PR title, not user-facing prose)
  const identity = repo
    ? `${repo}${mergeRequest ? '!' : '#'}${formattedNumber}`
    : `${mergeRequest ? '!' : '#'}${formattedNumber}`;
  return {
    number,
    url,
    repo,
    chipLabel,
    title,
    status,
    // i18n-ignore (chip identifier + PR title, both i18n-exempt)
    actionLabel: title ? `${chipLabel}: ${title}` : chipLabel,
    actionTooltip: (mergeRequest
      ? m.workspace_progress_viewMrIdentity_tooltip
      : m.workspace_progress_viewPrIdentity_tooltip)({ identity }),
  };
}

/**
 * One sidebar source for the View PR link and Changes-card PR action. The
 * workspace-linked PR wins; active monitors are the fallback used by View PR.
 */
export const selectWorkspaceActivePrSummary = store.createSelector<
  [wsId: string],
  WorkspaceActivePrSummary | null
>((state, wsId) => {
  const workspace = getItem(state.workspace.workspaces, wsId as Workspace['id']);
  const workspaceRepo =
    workspace?.repositoryOwner && workspace?.repositoryName
      ? `${workspace.repositoryOwner}/${workspace.repositoryName}`
      : undefined;

  const activePR = workspace?.activePullRequest;
  const number = activePR?.number ?? workspace?.prNumber;
  const url = activePR?.url ?? workspace?.prUrl;
  if (number !== undefined && number !== null && url) {
    return buildActivePrSummary({
      number,
      url,
      repo: workspaceRepo,
      chipLabel: workspaceRepo
        ? getPrChipLabel(workspaceRepo, number, workspaceRepo)
        : `#${number}`, // i18n-ignore (PR number identifier)
      title: activePR?.title || undefined,
      status: activePR ? activePrStatus(activePR) : 'unknown',
    });
  }

  const monitor = selectActiveReviewMonitors.select(state, wsId)[0];
  if (!monitor) return null;
  const snapshot = monitor.lastSnapshot;
  return buildActivePrSummary({
    number: monitor.prNumber,
    url: monitorUrl(monitor),
    mergeRequest: monitor.resource?.repository.provider === 'gitlab',
    repo: monitor.repo,
    chipLabel: monitorChipLabel(monitor, workspaceRepo),
    title: monitor.title || undefined,
    status: snapshot ? monitorPrStatus(snapshot.state, snapshot.isDraft) : 'unknown',
  });
});

export const selectWorkflowStage = store.createSelector<
  [wsId: string, input: WorkspaceProgressInput],
  WorkflowStage
>((state, wsId, input) => {
  const { gitStatus, taskStats, isAgentWorking } = input;
  const activePR = selectWorkspaceActivePullRequest.select(state, wsId) ?? undefined;

  // An agent working in a workspace without tasks holds every action back.
  if (isAgentWorking && taskStats.total === 0) {
    return 'none';
  }

  const hasUncommittedChanges = (gitStatus?.uncommittedCount ?? 0) > 0;
  const hasStagedChanges = (gitStatus?.stagedCount ?? 0) > 0;
  const hasUnpushedCommits = (gitStatus?.localCommits?.filter((c) => !c.isPushed).length ?? 0) > 0;
  const existingPR = gitStatus?.existingPR;
  const hasOpenTasks = taskStats.total > 0 && taskStats.completed < taskStats.total;

  if (existingPR) {
    if (existingPR.state === 'merged' || existingPR.state === 'closed') {
      // PR merged/closed: open tasks, uncommitted/staged changes, or unpushed
      // commits mean there is still new work. The just-merged branch's own
      // commits never read as unpushed here: per-commit `isPushed` is computed
      // against origin/<branch>, and those commits were pushed to open the PR.
      if (!hasUncommittedChanges && !hasStagedChanges && !hasUnpushedCommits && !hasOpenTasks) {
        return 'none';
      }
    } else if (existingPR.state === 'open') {
      return activePR?.reviewDecision === 'APPROVED' ? 'pr-approved' : 'none';
    }
  } else if (activePR && (activePR.status === 'Open' || activePR.status === 'Draft')) {
    // gitStatus not loaded yet, but we have cached activePullRequest - use it.
    return activePR.reviewDecision === 'APPROVED' ? 'pr-approved' : 'none';
  }

  if (hasOpenTasks) {
    return 'none';
  }
  if (hasUnpushedCommits && !hasUncommittedChanges) {
    return 'commits-unpushed';
  }
  if (hasStagedChanges) {
    return 'changes-staged';
  }
  if (hasUncommittedChanges) {
    return 'changes-unstaged';
  }
  return 'none';
});

export const selectWorkspaceProgressActions = store.createSelector<
  [wsId: string, input: WorkspaceProgressInput],
  WorkspaceProgressAction[]
>((state, wsId, input) => {
  const stage = selectWorkflowStage.select(state, wsId, input);
  const existingPR = input.gitStatus?.existingPR;
  const activePR = selectWorkspaceActivePullRequest.select(state, wsId) ?? undefined;
  const activePrSummary = selectWorkspaceActivePrSummary.select(state, wsId);
  const prUrl = activePrSummary?.url ?? resolvePrUrl(activePR, input);

  // The approved stage retains its dedicated Merge PR action.
  if (stage === 'pr-approved') {
    if (!prUrl) return [];
    return [
      {
        id: 'merge-pr',
        label: m.workspace_progress_mergePr_label(),
        iconKey: 'code-branch',
        tooltip: m.workspace_progress_mergePr_tooltip(),
        url: prUrl,
      },
    ];
  }

  // For every other stage, an openable PR takes priority over the
  // stage-based Review/Commit/Push actions.
  if (activePrSummary) {
    return [
      {
        id: 'view-pr',
        label: activePrSummary.actionLabel,
        iconKey: 'code-branch',
        tooltip: activePrSummary.actionTooltip,
        url: activePrSummary.url,
      },
    ];
  }

  if (prUrl) {
    return [
      {
        id: 'view-pr',
        label: m.workspace_progress_viewPr_label(),
        iconKey: 'code-branch',
        tooltip: m.workspace_progress_viewPr_tooltip(),
        url: prUrl,
      },
    ];
  }

  switch (stage) {
    case 'changes-unstaged':
      // Open or unstarted tasks stop at an earlier stage, so this stage means
      // every task is done or the workspace has none.
      return [
        {
          id: 'review-changes',
          label: m.workspace_progress_reviewAction_label(),
          iconKey: 'file-lines',
          tooltip: m.workspace_progress_reviewAction_tooltip(),
        },
      ];

    case 'changes-staged':
      return [
        {
          id: 'commit',
          label: m.workspace_progress_commit_label(),
          iconKey: 'check',
          tooltip: m.workspace_progress_commit_tooltip(),
        },
      ];

    case 'commits-unpushed':
      return [
        {
          id: 'push-or-create-pr',
          label: existingPR
            ? m.workspace_progress_pushChanges_label()
            : m.workspace_progress_createPr_label(),
          iconKey: 'code-pull-request',
          tooltip: existingPR
            ? m.workspace_progress_pushChanges_tooltip()
            : m.workspace_progress_createPr_tooltip(),
        },
      ];

    default:
      return [];
  }
});

/** Current workspace management proof; never inferred from an open tab or remembered dialog. */
export const selectWorkspaceActionContext = store.createSelector<[wsId: string], string | null>(
  (state, wsId) =>
    selectHostRole.select(state) !== 'guest' && selectWorkspaceManagementVisible.select(state, wsId)
      ? selectPrincipalActionContext.select(state)
      : null,
);

export const selectWorkspaceParticipationContext = store.createSelector<
  [wsId: string],
  string | null
>((state, wsId) =>
  workspaceParticipationContext(selectWorkspaceAuthority.select(state), wsId, () =>
    selectWorkspaceById.select(state, wsId),
  ),
);

export const selectWorkspacePermissionContext = store.createSelector<[wsId: string], string | null>(
  (state, wsId) =>
    workspacePermissionContext(selectWorkspaceAuthority.select(state), wsId, () =>
      selectWorkspaceById.select(state, wsId),
    ),
);

/** workspace.update collaborator fields from the frozen daemon capability contract. */
export const selectWorkspaceUpdateContext = store.createSelector<
  [wsId: string, fields: string[]],
  string | null
>((state, wsId, fields) => {
  const context = selectWorkspaceParticipationContext.select(state, wsId);
  if (!context) return null;
  // workspace.update has a scoped owner/manager gate, independently of the
  // host-execution gate on scripts, terminals and direct lifecycle methods.
  if (selectWorkspaceManagementVisible.select(state, wsId)) return context;
  return fields.every((field) =>
    ['id', 'title', 'tags', 'statusMessage', 'statusImageAssetId'].includes(field),
  )
    ? context
    : null;
});

/** Guest Manager adds only agent setup and saved-script operation, never host execution. */
export const selectWorkspaceGuestManagerContext = store.createSelector<
  [wsId: string],
  string | null
>((state, wsId) => {
  if (wsId === CHIEF_WORKSPACE_ID || wsId === ROOT_WORKSPACE_ID) return null;
  if (selectPrincipalSnapshot.select(state)?.capabilities.workspaceGuestRoles !== true) return null;
  if (selectWorkspaceById.select(state, wsId)?.myRole !== 'manager') return null;
  return selectWorkspaceParticipationContext.select(state, wsId);
});

export const selectWorkspaceAgentManagementContext = store.createSelector<
  [wsId: string],
  string | null
>(
  (state, wsId) =>
    selectWorkspaceActionContext.select(state, wsId) ??
    selectWorkspaceGuestManagerContext.select(state, wsId),
);

export const selectWorkspaceSavedScriptContext = store.createSelector<
  [wsId: string],
  string | null
>(
  (state, wsId) =>
    selectWorkspaceActionContext.select(state, wsId) ??
    selectWorkspaceGuestManagerContext.select(state, wsId),
);

/** Workspace owners retain script reads independently of host-execution authority. */
export const selectWorkspaceScriptReadContext = store.createSelector<[wsId: string], string | null>(
  (state, wsId) =>
    selectWorkspaceSavedScriptContext.select(state, wsId) ??
    (selectCanManageWorkspace.select(state, wsId)
      ? selectWorkspaceParticipationContext.select(state, wsId)
      : null),
);

export const selectHidesAgentCreationActions = store.createSelector<[wsId: string], boolean>(
  (state, wsId) => selectWorkspaceAgentManagementContext.select(state, wsId) === null,
);

/**
 * Named provider profiles (§5.54) are the host administrator's private
 * configuration. A guest — a guest window, or a seat that cannot manage the
 * workspace's agents — never sees their names: profile labels read as the
 * bare provider instead (a guest's catalog cannot resolve them anyway, so
 * they would otherwise read "Removed profile"). Fails closed, like the agent
 * management gate, while the window's identity is still settling.
 */
export const selectHidesProviderProfileNames = store.createSelector<[wsId: string], boolean>(
  (state, wsId) =>
    selectHostRole.select(state) === 'guest' ||
    (!!wsId && selectHidesAgentCreationActions.select(state, wsId)),
);
