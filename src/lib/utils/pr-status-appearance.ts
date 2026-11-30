import type { IconDefinition } from '@fortawesome/fontawesome-common-types';
import {
  faCircleCheck,
  faCircleExclamation,
  faCircleXmark,
  faClock,
  faHourglassHalf,
} from '@fortawesome/free-solid-svg-icons';
import { m } from '$shared/paraglide/messages.js';
import { getPRStatusPresentation } from '$lib/components/workspace/sidebar/workspace-pr-presentation';
import type { ReviewMonitorRow } from '$shared/types/pr-monitor';

export type PrLifecycle = 'open' | 'draft' | 'merged' | 'closed';

export type PrStatusKind =
  | PrLifecycle
  | 'queued'
  | 'conflict'
  | 'ciFailed'
  | 'changesRequested'
  | 'ciRunning'
  | 'reviewRequired'
  | 'approved';

/** Facts a surface knows about one PR. Absent or null facts are "not reported". */
export interface PrStatusFacts {
  lifecycle: PrLifecycle;
  isInMergeQueue?: boolean | null;
  hasConflicts?: boolean | null;
  failedChecks?: number | null;
  pendingChecks?: number | null;
  reviewDecision?: string | null;
}

export interface PrStatusAppearance {
  kind: PrStatusKind;
  icon: IconDefinition;
  foregroundClass: string;
  backgroundClass: string;
  label: string;
}

/**
 * The one status a PR shows. Only an open PR is refined; the first match
 * wins: queued, conflict, CI failed, changes requested, CI running, review
 * required, approved.
 */
export function getPrStatusKind(facts: PrStatusFacts): PrStatusKind {
  if (facts.lifecycle !== 'open') return facts.lifecycle;
  if (facts.isInMergeQueue === true) return 'queued';
  if (facts.hasConflicts === true) return 'conflict';
  if ((facts.failedChecks ?? 0) > 0) return 'ciFailed';
  if (facts.reviewDecision === 'CHANGES_REQUESTED') return 'changesRequested';
  if ((facts.pendingChecks ?? 0) > 0) return 'ciRunning';
  if (facts.reviewDecision === 'REVIEW_REQUIRED') return 'reviewRequired';
  if (facts.reviewDecision === 'APPROVED') return 'approved';
  return 'open';
}

const SUCCESS = { foregroundClass: 'text-success', backgroundClass: 'bg-success/10' };
const DANGER = { foregroundClass: 'text-danger', backgroundClass: 'bg-danger-background/10' };
const MUTED = { foregroundClass: 'text-muted-foreground', backgroundClass: 'bg-muted' };

/** Lifecycle states keep the sidebar PR list's presentation. */
function lifecycleAppearance(lifecycle: PrLifecycle): Omit<PrStatusAppearance, 'kind'> {
  const presentation = getPRStatusPresentation(lifecycle, false);
  return {
    icon: presentation.statusIcon,
    foregroundClass: presentation.foregroundClass,
    backgroundClass: presentation.backgroundClass,
    label: presentation.accessibleStateLabel,
  };
}

const APPEARANCE: Record<PrStatusKind, () => Omit<PrStatusAppearance, 'kind'>> = {
  open: () => lifecycleAppearance('open'),
  draft: () => lifecycleAppearance('draft'),
  merged: () => lifecycleAppearance('merged'),
  closed: () => lifecycleAppearance('closed'),
  queued: () => ({
    icon: faHourglassHalf,
    foregroundClass: 'text-info',
    backgroundClass: 'bg-info/10',
    label: m.workspace_prSection_statusQueued_label(),
  }),
  conflict: () => ({
    icon: faCircleExclamation,
    ...DANGER,
    label: m.home_pr_badge_conflict(),
  }),
  ciFailed: () => ({ icon: faCircleXmark, ...DANGER, label: m.home_pr_badge_ci_failed() }),
  changesRequested: () => ({
    icon: faCircleExclamation,
    ...DANGER,
    label: m.home_integrations_review_changes_requested(),
  }),
  ciRunning: () => ({ icon: faClock, ...MUTED, label: m.home_pr_badge_ci_running() }),
  reviewRequired: () => ({ icon: faClock, ...MUTED, label: m.home_pr_badge_review_required() }),
  approved: () => ({
    icon: faCircleCheck,
    ...SUCCESS,
    label: m.home_integrations_review_approved(),
  }),
};

export function getPrStatusAppearance(facts: PrStatusFacts): PrStatusAppearance {
  const kind = getPrStatusKind(facts);
  return { kind, ...APPEARANCE[kind]() };
}

/**
 * Footer facts from a PR monitor snapshot: queue, conflicts and failing
 * checks only. Null before the first poll and once the PR is no longer open
 * (the monitor clears on close or merge).
 */
export function getMonitorPrStatusFacts(
  snapshot: ReviewMonitorRow['lastSnapshot'],
): PrStatusFacts | null {
  if (!snapshot || snapshot.state !== 'open') return null;
  return {
    lifecycle: snapshot.isDraft === true ? 'draft' : 'open',
    isInMergeQueue: snapshot.isInMergeQueue,
    hasConflicts: snapshot.hasConflicts,
    failedChecks: Math.max(snapshot.checks.failed ?? 0, snapshot.checks.failingRequired ?? 0),
  };
}
