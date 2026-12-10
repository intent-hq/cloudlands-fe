import type { ReviewMonitorRow, ReviewMonitorExtension } from '$shared/types/pr-monitor';
import { reviewTargetKey } from '$shared/types/repository-context';
import { getPrChipLabel } from './pr-chip-label';
import { m } from '$shared/paraglide/messages.js';

type MonitorIdentity = ReviewMonitorExtension & {
  monitorId?: string;
  repo: string;
  prNumber: number;
  url?: string | null;
};

export function isMergeRequest(row: ReviewMonitorExtension): boolean {
  return row.resource?.repository.provider === 'gitlab';
}

export function monitorNumber(row: ReviewMonitorExtension, number: number): string {
  return `${isMergeRequest(row) ? '!' : '#'}${number}`;
}

/** Only the legacy GitHub contract permits reconstructing a URL. */
export function monitorUrl(row: MonitorIdentity): string {
  return (
    row.url ??
    (row.resource || row.monitorAvailability || row.url === null
      ? ''
      : `https://github.com/${row.repo}/pull/${row.prNumber}`)
  );
}

export function monitorChipLabel(row: MonitorIdentity, workspaceRepo?: string): string {
  return isMergeRequest(row)
    ? `${row.repo} !${row.prNumber}`
    : getPrChipLabel(row.repo, row.prNumber, workspaceRepo);
}

export function monitorIdentity(row: MonitorIdentity): string {
  return row.resource
    ? reviewTargetKey(row.resource)
    : row.monitorAvailability
      ? `unresolved:${row.monitorId}`
      : `${row.repo.toLowerCase()}#${row.prNumber}`;
}

/** Availability replaces the existing status sentence, never an extra provider panel. */
export function monitorAvailabilitySummary(row: ReviewMonitorExtension): string | undefined {
  switch (row.monitorAvailability?.state) {
    case undefined:
    case 'available':
      return undefined;
    case 'pending':
      return m.chat_chatMessage_loading_label();
    case 'reconnect-required':
      return m.chat_monitoredPrs_status_reconnect();
    case 'restricted':
      return m.chat_monitoredPrs_status_restricted();
    case 'unresolved':
      return m.chat_monitoredPrs_status_unresolved();
    default:
      return m.chat_monitoredPrs_status_unknown();
  }
}

export function hasUnknownMonitorFacts(
  snapshot: NonNullable<ReviewMonitorRow['lastSnapshot']>,
): boolean {
  return (
    snapshot.isDraft === null ||
    snapshot.hasConflicts === null ||
    snapshot.isBehind === null ||
    Object.values(snapshot.checks).some((value) => value === null) ||
    snapshot.approvals.have === null ||
    snapshot.approvals.changesRequested === null ||
    (snapshot.availability !== undefined &&
      Object.values(snapshot.availability).some((value) => value !== 'available'))
  );
}

/** Canonical instance context for existing tooltips and accessible labels.
 * Kept out of the compact visible label so ordinary row geometry stays shared. */
export function monitorAccessibleLabel(label: string, row: ReviewMonitorExtension): string {
  if (!isMergeRequest(row) || !row.resource) return label;
  const instance = new URL(row.resource.repository.instanceBaseUrl);
  return `${label} (${instance.host}${instance.pathname.replace(/\/$/, '')})`;
}

export interface ReviewMonitorTrayStatus {
  label: string;
  /** A state the user must act on: failing checks, conflicts, requested changes or approvals. */
  attention: boolean;
}

/** One short status for a watched review in the composer watch tray. */
export function reviewMonitorTrayStatus(
  row: ReviewMonitorRow,
  now: number = Date.now(),
): ReviewMonitorTrayStatus {
  const status = (label: string, attention = false) => ({ label, attention });
  const pausedUntil =
    row.pausedUntil ??
    (row.monitorAvailability?.state === 'backoff' ? row.monitorAvailability.retryAt : undefined);
  if (pausedUntil && new Date(pausedUntil).getTime() > now)
    return status(m.chat_watchTray_statusPaused_label());
  const availability = row.monitorAvailability?.state;
  if (availability && availability !== 'available' && availability !== 'backoff')
    return availability === 'pending'
      ? status(m.chat_watchTray_statusChecking_label())
      : status(m.chat_eventSubscriptions_needsAttention_label(), true);
  const snapshot = row.lastSnapshot;
  if (!snapshot) return status(m.chat_watchTray_statusChecking_label());
  if (snapshot.isDraft) return status(m.chat_watchTray_statusDraft_label());
  if (snapshot.state === 'open' && snapshot.isInMergeQueue)
    return status(m.chat_watchTray_statusMerging_label());
  if (snapshot.hasConflicts) return status(m.chat_watchTray_statusConflicts_label(), true);
  if ((snapshot.checks.failingRequired ?? 0) > 0 || (snapshot.checks.failed ?? 0) > 0)
    return status(m.chat_watchTray_statusChecksFailing_label(), true);
  if ((snapshot.approvals.changesRequested ?? 0) > 0)
    return status(m.chat_watchTray_statusChangesRequested_label(), true);
  if (
    snapshot.approvals.needed != null &&
    snapshot.approvals.have !== null &&
    snapshot.approvals.have < snapshot.approvals.needed
  )
    return status(m.chat_watchTray_statusNeedsApproval_label(), true);
  if ((snapshot.checks.pendingRequired ?? 0) > 0)
    return status(m.chat_watchTray_statusChecksRunning_label());
  if (snapshot.isBehind) return status(m.chat_watchTray_statusBehind_label());
  if (
    (snapshot.threads.resolutionRequired && snapshot.threads.unresolved !== 0) ||
    snapshot.mergeable === false ||
    snapshot.mergeBlockedReason
  )
    return status(m.chat_watchTray_statusBlocked_label());
  if (
    snapshot.state === 'open' &&
    !hasUnknownMonitorFacts(snapshot) &&
    snapshot.mergeable === true &&
    snapshot.rulesKnown &&
    snapshot.checks.requiredKnown &&
    snapshot.approvals.needed != null
  )
    return status(m.chat_watchTray_statusReady_label());
  return status(m.chat_watchTray_statusChecking_label());
}
