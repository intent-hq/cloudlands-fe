import { m } from '$shared/paraglide/messages.js';
import { formatInteger } from '$lib/i18n/format';
import type { PrMonitorWakeAttribution } from './pr-monitor-wake-attribution';

type Event =
  | 'comments'
  | 'completed'
  | 'restarted'
  | 'failed'
  | 'checks'
  | 'commits'
  | 'reviews'
  | 'approvals'
  | 'threads'
  | 'draft'
  | 'readyForReview'
  | 'other';

/** Summarize delivered monitor sentences, never the subsequent snapshot checklist. */
export function getPrMonitorWakeSummary(
  attribution: PrMonitorWakeAttribution,
  bodyText: string,
): string {
  const kind = attribution.resource?.repository.provider === 'gitlab' ? 'MR' : 'PR';
  const review = `${kind === 'MR' ? '!' : '#'}${attribution.prNumber}`;
  const fallback = () => m.chat_prMonitorWakeSummary_update_summary({ review });
  const body = bodyText.trim();
  const terminal =
    /^"[^\n]*" (was MERGED|was CLOSED without merging) \([^\n]+\)\.\n\nMonitoring has STOPPED — this monitor is retired and will not report again\.(?:\n\nChanges since the last report:\n[\s\S]*)?$/.exec(
      body,
    );
  if (terminal)
    return terminal[1] === 'was MERGED'
      ? m.chat_prMonitorWakeSummary_merged_summary({ review })
      : m.chat_prMonitorWakeSummary_closed_summary({ review });
  if (
    /^This monitor was cancelled (?:from the app|because its workspace was archived) — it will not report again\.$/.test(
      body,
    )
  )
    return m.chat_prMonitorWakeSummary_monitorStopped_summary({ review });

  const boundary = `\n\nWhere the ${kind} stands now:\n`;
  const end = body.indexOf(boundary);
  if (end < 0) return fallback();
  const changes = body.slice(0, end);
  const header = /^([1-9][0-9]*) (change|changes) detected on "[^\n]*" \([^\n]+\):\n/.exec(changes);
  if (!header) return fallback();
  const count = Number(header[1]);
  const lines = changes.slice(header[0].length).split('\n');
  if (
    !Number.isSafeInteger(count) ||
    lines.length !== count ||
    (count === 1 ? header[2] !== 'change' : header[2] !== 'changes') ||
    lines.some((line) => !line.startsWith('- '))
  )
    return fallback();

  const events = new Set<Event>();
  let comments = 0;
  for (const bullet of lines) {
    const line = bullet.slice(2);
    const comment =
      /^\+([1-9][0-9]*) (?:conversation|review) (comment|comments) \(([0-9]+) total\)$/.exec(line);
    if (comment) {
      const delta = Number(comment[1]);
      const total = Number(comment[3]);
      if (
        !Number.isSafeInteger(delta) ||
        !Number.isSafeInteger(total) ||
        total < delta ||
        (delta === 1 ? comment[2] !== 'comment' : comment[2] !== 'comments')
      ) {
        events.add('other');
        continue;
      }
      comments += delta;
      events.add('comments');
    } else if (
      /^all checks passed \([1-9][0-9]*\)$/.test(line) ||
      /^all checks completed: [0-9]+ passed(?:, [0-9]+ failed(?:, [1-9][0-9]* skipped \(.+\))?|, [1-9][0-9]* skipped \(.+\))$/.test(
        line,
      )
    ) {
      events.add('completed');
    } else if (
      /^check .+: (?:pending|passed|failed|skipped) → failed$/.test(line) ||
      /^check started: .+ \(failed\)$/.test(line)
    )
      events.add('failed');
    else if (/^check .+: (?:passed|failed|skipped) → pending$/.test(line)) events.add('restarted');
    else if (
      /^check started: .+ \(pending\)$/.test(line) ||
      /^check removed: .+$/.test(line) ||
      /^check .+: (?:pending|passed|failed|skipped) → (?:pending|passed|failed|skipped)$/.test(
        line,
      ) ||
      /^check .+ is (?:now|no longer) required to merge$/.test(line)
    )
      events.add('checks');
    else if (/^new commits pushed \(head is now (?:[a-fA-F0-9]+|unknown)\)$/.test(line))
      events.add('commits');
    else if (
      /^new review from .+: (?:approved|changes requested|commented|dismissed|pending)(?: on .+)?$/.test(
        line,
      ) ||
      /^review decision: [A-Za-z_]+ → [A-Za-z_]+$/.test(line) ||
      /^changes-requested reviews: [0-9]+ → [0-9]+$/.test(line)
    )
      events.add('reviews');
    else if (
      /^(?:new approval|approval withdrawn) \([0-9]+ → [0-9]+ approving\)$/.test(line) ||
      /^required approvals: (?:[0-9]+|unknown) → (?:[0-9]+|unknown)$/.test(line)
    )
      events.add('approvals');
    else if (
      /^thread\(s\) (?:resolved|unresolved\/opened): [0-9]+ → [0-9]+ unresolved$/.test(line) ||
      /^review threads readable again: [0-9]+ unresolved$/.test(line)
    )
      events.add('threads');
    else if (line === 'marked as draft') events.add('draft');
    else if (line === 'marked ready for review') events.add('readyForReview');
    // Mergeability settling often accompanies CI completion; it is never permission or readiness.
    else if (!/^merge state: [A-Z_]+ → [A-Z_]+$/.test(line)) events.add('other');
  }

  const checkEvents: Event[] = ['failed', 'restarted', 'completed', 'checks'];
  const checkEvent = checkEvents.find((event) => events.has(event));
  for (const event of checkEvents) events.delete(event);
  if (checkEvent) events.add(checkEvent);
  if (events.size > 1) return m.chat_prMonitorWakeSummary_updates_summary({ review });
  const event = [...events][0];
  if (event === 'comments' && Number.isSafeInteger(comments))
    return comments === 1
      ? m.chat_prMonitorWakeSummary_comments_one({ review })
      : m.chat_prMonitorWakeSummary_comments_many({ review, count: formatInteger(comments) });
  const summaries = {
    completed: m.chat_prMonitorWakeSummary_checksCompleted_summary,
    restarted: m.chat_prMonitorWakeSummary_checksRestarted_summary,
    failed: m.chat_prMonitorWakeSummary_checksFailed_summary,
    checks: m.chat_prMonitorWakeSummary_checksChanged_summary,
    commits: m.chat_prMonitorWakeSummary_commits_summary,
    reviews: m.chat_prMonitorWakeSummary_reviews_summary,
    approvals: m.chat_prMonitorWakeSummary_approvals_summary,
    threads: m.chat_prMonitorWakeSummary_threads_summary,
    draft: m.chat_prMonitorWakeSummary_draft_summary,
    readyForReview: m.chat_prMonitorWakeSummary_readyForReview_summary,
  };
  return event && event in summaries
    ? summaries[event as keyof typeof summaries]({ review })
    : fallback();
}
