import type { WorkspaceGitStatus } from '$features/accept-changes/types';
import type { TaskStats } from '$shared/utils/task-stats';

/**
 * The workflow stage a workspace is currently in, derived from git status,
 * task progress, and pull-request state. Drives the progress card copy/actions.
 */
export type WorkflowStage =
  | 'none' // No stage action: an agent works with no tasks, tasks are open, an unapproved PR is open, or nothing is left
  | 'pr-approved' // PR approved, ready to merge
  | 'commits-unpushed' // Local commits, ready to push/create PR
  | 'changes-staged' // Staged changes, ready to commit
  | 'changes-unstaged'; // Unstaged changes to review

/**
 * Presentational, non-store inputs the progress selectors read. PR data is NOT
 * part of this input — it is read authoritatively from the workspace slice by id.
 */
export interface WorkspaceProgressInput {
  gitStatus: WorkspaceGitStatus | null;
  taskStats: TaskStats;
  isAgentWorking: boolean;
}

/** Normalized PR status for the active-PR summary chip. */
export type WorkspaceActivePrStatus = 'open' | 'merged' | 'closed' | 'draft' | 'unknown';

/** Shared PR action presentation for sidebar surfaces. */
export interface WorkspaceActivePrSummary {
  number: number;
  url: string;
  /** `owner/name` of the PR's repo when known (workspace repo or monitor repo). */
  repo?: string;
  /**
   * `repo #N` / `owner/repo #N` identifier per the `getPrChipLabel` convention;
   * `#N` when the repo cannot be determined at all.
   */
  chipLabel: string;
  /** PR title; absent when the source carries none (legacy path, unpolled monitor). */
  title?: string;
  status: WorkspaceActivePrStatus;
  actionLabel: string;
  actionTooltip: string;
}

/** Semantic identifier mapping a progress action to a component onClick handler. */
type WorkspaceProgressActionId =
  'review-changes' | 'commit' | 'push-or-create-pr' | 'view-pr' | 'merge-pr';

/** Semantic icon key the component maps to a concrete fa-icon. */
export type WorkspaceProgressActionIconKey =
  'file-lines' | 'check' | 'code-pull-request' | 'code-branch';

/**
 * Pure, serializable action descriptor. Contains no onClick closures or icon
 * objects — the component resolves those from `id`/`iconKey`. `url` is set for
 * PR-open / PR-approved descriptors.
 */
export interface WorkspaceProgressAction {
  id: WorkspaceProgressActionId;
  label: string;
  iconKey: WorkspaceProgressActionIconKey;
  tooltip?: string;
  url?: string;
}
