import { describe, expect, it } from 'vitest';
import {
  faCircleExclamation,
  faCircleXmark,
  faCodeMerge,
  faCodePullRequest,
  faHourglassHalf,
} from '@fortawesome/free-solid-svg-icons';
import type { ReviewMonitorRow } from '$shared/types/pr-monitor';
import {
  getMonitorPrStatusFacts,
  getPrStatusAppearance,
  type PrStatusFacts,
} from './pr-status-appearance';

const getPrStatusKind = (facts: PrStatusFacts) => getPrStatusAppearance(facts).kind;

const open: PrStatusFacts = { lifecycle: 'open' };

type Snapshot = NonNullable<ReviewMonitorRow['lastSnapshot']>;

function snapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    state: 'open',
    isDraft: false,
    hasConflicts: false,
    isBehind: false,
    mergeable: true,
    checks: {
      total: 3,
      passed: 3,
      failed: 0,
      pending: 0,
      failingRequired: 0,
      pendingRequired: 0,
      requiredKnown: true,
    },
    approvals: { decision: 'APPROVED', have: 1, needed: 1, changesRequested: 0 },
    threads: { unresolved: 0, resolutionRequired: true },
    rulesKnown: true,
    ...overrides,
  };
}

describe('getPrStatusKind', () => {
  it('ranks queued, conflict, CI failed, changes requested, CI running, review required, approved', () => {
    const all: PrStatusFacts = {
      lifecycle: 'open',
      isInMergeQueue: true,
      hasConflicts: true,
      failedChecks: 1,
      pendingChecks: 1,
      reviewDecision: 'CHANGES_REQUESTED',
    };
    expect(getPrStatusKind(all)).toBe('queued');
    expect(getPrStatusKind({ ...all, isInMergeQueue: false })).toBe('conflict');
    expect(getPrStatusKind({ ...all, isInMergeQueue: false, hasConflicts: false })).toBe(
      'ciFailed',
    );
    const noFailures = { ...all, isInMergeQueue: false, hasConflicts: false, failedChecks: 0 };
    expect(getPrStatusKind(noFailures)).toBe('changesRequested');
    expect(getPrStatusKind({ ...noFailures, reviewDecision: 'REVIEW_REQUIRED' })).toBe('ciRunning');
    expect(
      getPrStatusKind({ ...noFailures, pendingChecks: 0, reviewDecision: 'REVIEW_REQUIRED' }),
    ).toBe('reviewRequired');
    expect(getPrStatusKind({ ...noFailures, pendingChecks: 0, reviewDecision: 'APPROVED' })).toBe(
      'approved',
    );
    expect(getPrStatusKind(open)).toBe('open');
  });

  it('treats null or absent facts as not reported', () => {
    expect(
      getPrStatusKind({
        lifecycle: 'open',
        isInMergeQueue: null,
        hasConflicts: null,
        failedChecks: null,
        pendingChecks: null,
        reviewDecision: null,
      }),
    ).toBe('open');
  });

  it.each(['draft', 'merged', 'closed'] as const)(
    'keeps the %s lifecycle over leftover open-PR facts',
    (lifecycle) => {
      expect(
        getPrStatusKind({ lifecycle, isInMergeQueue: true, hasConflicts: true, failedChecks: 2 }),
      ).toBe(lifecycle);
    },
  );
});

describe('getPrStatusAppearance', () => {
  it.each([
    [open, faCodePullRequest, 'text-success', 'Open'],
    [{ ...open, isInMergeQueue: true }, faHourglassHalf, 'text-queued', 'Queued'],
    [{ ...open, hasConflicts: true }, faCircleExclamation, 'text-danger', 'Conflict'],
    [{ ...open, failedChecks: 1 }, faCircleXmark, 'text-danger', 'CI failed'],
    [{ lifecycle: 'draft' }, faCodePullRequest, 'text-muted-foreground', 'Draft'],
    [{ lifecycle: 'merged' }, faCodeMerge, 'text-purple-500', 'Merged'],
    [{ lifecycle: 'closed' }, faCodePullRequest, 'text-danger', 'Closed'],
  ] as const)('maps %o to its icon, color and label', (facts, icon, color, label) => {
    const appearance = getPrStatusAppearance(facts);
    expect(appearance.icon).toBe(icon);
    expect(appearance.foregroundClass).toBe(color);
    expect(appearance.label).toBe(label);
  });
});

describe('getMonitorPrStatusFacts', () => {
  it('has no facts before the first snapshot or for a PR that is no longer open', () => {
    expect(getMonitorPrStatusFacts(undefined)).toBeNull();
    expect(getMonitorPrStatusFacts(null)).toBeNull();
    expect(getMonitorPrStatusFacts(snapshot({ state: 'merged' }))).toBeNull();
    expect(getMonitorPrStatusFacts(snapshot({ state: 'closed' }))).toBeNull();
  });

  it('maps queue, conflict and failing checks for the footer states', () => {
    const kind = (overrides: Partial<Snapshot>) =>
      getPrStatusKind(getMonitorPrStatusFacts(snapshot(overrides))!);
    expect(kind({})).toBe('open');
    expect(kind({ isInMergeQueue: true, hasConflicts: true })).toBe('queued');
    expect(kind({ hasConflicts: true })).toBe('conflict');
    expect(kind({ isDraft: true, isInMergeQueue: true })).toBe('draft');
    expect(kind({ checks: { ...snapshot().checks, failed: 2 } })).toBe('ciFailed');
    expect(kind({ checks: { ...snapshot().checks, failed: 0, failingRequired: 1 } })).toBe(
      'ciFailed',
    );
  });

  it('does not surface review or pending-check states in the footer', () => {
    const facts = getMonitorPrStatusFacts(
      snapshot({
        checks: { ...snapshot().checks, pending: 2, pendingRequired: 1 },
        approvals: { decision: 'CHANGES_REQUESTED', have: 0, needed: 1, changesRequested: 1 },
      }),
    )!;
    expect(getPrStatusKind(facts)).toBe('open');
  });

  it('keeps unknown qualified facts unknown instead of failing or conflicting', () => {
    const unknown = snapshot({
      isDraft: null,
      hasConflicts: null,
      checks: {
        total: null,
        passed: null,
        failed: null,
        pending: null,
        failingRequired: null,
        pendingRequired: null,
        requiredKnown: false,
      },
    });
    expect(getPrStatusKind(getMonitorPrStatusFacts(unknown)!)).toBe('open');
  });
});
