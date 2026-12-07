import { describe, expect, it } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import { formatInteger } from '$lib/i18n/format';
import type { PrMonitorWakeAttribution } from './pr-monitor-wake-attribution';
import { getPrMonitorWakeSummary } from './pr-monitor-wake-summary';

const attribution: PrMonitorWakeAttribution = {
  monitorId: 'monitor',
  repo: 'team/project',
  prNumber: 232,
};
function delivered(
  changes: string[],
  checklist = '- checks: 0 passed, 4 failed, 2 pending (of 6)',
) {
  return `${changes.length} change${changes.length === 1 ? '' : 's'} detected on "Review" (https://github.com/team/project/pull/232):\n${changes.map((line) => `- ${line}`).join('\n')}\n\nWhere the PR stands now:\n${checklist}`;
}

describe('delivered review monitor summaries', () => {
  it.each([
    ['+1 conversation comment (9 total)', 1],
    ['+2 review comments (4 total)', 2],
    ['+1234 conversation comments (5000 total)', 1234],
  ] as const)('counts positive delivered comments: %s', (line, count) => {
    expect(getPrMonitorWakeSummary(attribution, delivered([line]))).toBe(
      count === 1
        ? m.chat_prMonitorWakeSummary_comments_one({ review: '#232' })
        : m.chat_prMonitorWakeSummary_comments_many({
            review: '#232',
            count: formatInteger(count),
          }),
    );
  });

  it('combines positive conversation and review deltas without counting their totals', () => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        delivered(['+1 conversation comment (90 total)', '+2 review comments (12 total)']),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_comments_many({ review: '#232', count: formatInteger(3) }));
  });

  it.each([
    ['all checks completed: 36 passed, 5 skipped (optional, docs)', 'completed'],
    ['all checks completed: 3 passed, 2 failed', 'completed'],
    ['all checks passed (41)', 'completed'],
    ['check unit: passed → pending', 'restarted'],
    ['check started: unit (failed)', 'failed'],
    ['check unit: pending → failed', 'failed'],
  ] as const)(
    'summarizes the delivered check event without claiming merge readiness: %s',
    (line, kind) => {
      const expected = {
        completed: m.chat_prMonitorWakeSummary_checksCompleted_summary,
        restarted: m.chat_prMonitorWakeSummary_checksRestarted_summary,
        failed: m.chat_prMonitorWakeSummary_checksFailed_summary,
      }[kind];
      expect(getPrMonitorWakeSummary(attribution, delivered([line]))).toBe(
        expected({ review: '#232' }),
      );
    },
  );

  it('keeps a completion meaningful beside a merge-state update', () => {
    expect(
      getPrMonitorWakeSummary(
        { ...attribution, prNumber: 1003 },
        delivered([
          'all checks completed: 36 passed, 5 skipped (optional)',
          'merge state: UNSTABLE → CLEAN',
        ]),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_checksCompleted_summary({ review: '#1003' }));
  });

  it('recognizes restarted checks despite removal of another check', () => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        delivered([
          'check unit: passed → pending',
          'check build: passed → pending',
          'check removed: old job',
        ]),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_checksRestarted_summary({ review: '#232' }));
  });

  it.each([
    ['new commits pushed (head is now aabbccdd)', m.chat_prMonitorWakeSummary_commits_summary],
    [
      'new review from person: approved on aabbccdd (current head)',
      m.chat_prMonitorWakeSummary_reviews_summary,
    ],
    ['approval withdrawn (2 → 1 approving)', m.chat_prMonitorWakeSummary_approvals_summary],
    ['thread(s) resolved: 4 → 2 unresolved', m.chat_prMonitorWakeSummary_threads_summary],
    ['marked as draft', m.chat_prMonitorWakeSummary_draft_summary],
    ['marked ready for review', m.chat_prMonitorWakeSummary_readyForReview_summary],
  ] as const)('retains the meaning of a normal delivered change: %s', (line, expected) => {
    expect(getPrMonitorWakeSummary(attribution, delivered([line]))).toBe(
      expected({ review: '#232' }),
    );
  });

  it('uses a general updates phrase for distinct event categories', () => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        delivered([
          '+1 conversation comment (3 total)',
          'new commits pushed (head is now aabbccdd)',
        ]),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_updates_summary({ review: '#232' }));
  });

  it.each([
    '',
    'Legacy checks are all passing.',
    'Where the PR stands now:\n- +1 conversation comment (9 total)\n- all checks passed (7)',
    '1 change detected on "Review" (url):\n- +1 conversation comment (9 total)',
    '2 changes detected on "Review" (url):\n- +1 conversation comment (9 total)\n\nWhere the PR stands now:\n- state: open',
    delivered(['-1 conversation comment (8 total)']),
    delivered(['+0 conversation comments (8 total)']),
    delivered(['+1 conversation comments (8 total)']),
    delivered(['+9 conversation comments (2 total)']),
    delivered(['unrecognized change']),
    delivered(['all checks passed (unknown)']),
  ])(
    'does not invent an event from unknown, malformed, removed or snapshot content: %s',
    (body) => {
      expect(getPrMonitorWakeSummary(attribution, body)).toBe(
        m.chat_prMonitorWakeSummary_update_summary({ review: '#232' }),
      );
    },
  );

  it('never reads the snapshot checklist as additional delivered changes', () => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        delivered(
          ['+1 review comment (3 total)'],
          '- new commits pushed (head is now aabbccdd)\n- all checks passed (44)\n- state: merged',
        ),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_comments_one({ review: '#232' }));
  });

  it.each([
    ['was MERGED', m.chat_prMonitorWakeSummary_merged_summary],
    ['was CLOSED without merging', m.chat_prMonitorWakeSummary_closed_summary],
  ] as const)('recognizes the delivered terminal envelope: %s', (outcome, expected) => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        `"Review" ${outcome} (https://github.com/team/project/pull/232).\n\nMonitoring has STOPPED — this monitor is retired and will not report again.`,
      ),
    ).toBe(expected({ review: '#232' }));
  });

  it('summarizes a delivered monitor cancellation without inferring resource state', () => {
    expect(
      getPrMonitorWakeSummary(
        attribution,
        'This monitor was cancelled from the app — it will not report again.',
      ),
    ).toBe(m.chat_prMonitorWakeSummary_monitorStopped_summary({ review: '#232' }));
    expect(
      getPrMonitorWakeSummary(
        { ...attribution, monitorAvailability: { state: 'unavailable' } },
        'Unknown notification',
      ),
    ).toBe(m.chat_prMonitorWakeSummary_update_summary({ review: '#232' }));
  });

  it('uses only validated GitLab attribution for MR identifiers', () => {
    const mr: PrMonitorWakeAttribution = {
      ...attribution,
      resource: {
        repository: {
          provider: 'gitlab',
          instanceBaseUrl: 'https://forge.example/gitlab',
          projectPath: 'team/project',
        },
        kind: 'merge-request',
        number: 232,
      },
    };
    expect(
      getPrMonitorWakeSummary(
        mr,
        delivered(['+1 review comment (3 total)']).replace('Where the PR', 'Where the MR'),
      ),
    ).toBe(m.chat_prMonitorWakeSummary_comments_one({ review: '!232' }));
    expect(getPrMonitorWakeSummary(attribution, 'MR !999 all checks passed')).toBe(
      m.chat_prMonitorWakeSummary_update_summary({ review: '#232' }),
    );
  });
});
