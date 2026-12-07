import type { AgentMessage } from '$shared/types';

const base = Date.parse('2026-12-03T18:47:00Z');
const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();
const text = (value: string) => [{ type: 'text' as const, text: value }];
const coordinator = {
  type: 'agent_message',
  fromAgentId: 'daily-coordinator',
  fromAgentName: 'L1 Coordination of the daily work',
};
const daemonClient = {
  type: 'agent_message',
  fromAgentId: 'daemon-client',
  fromAgentName: 'M2.2 Daemon client and device pairing',
};
const coordinatorHeader =
  '[MESSAGE FROM AGENT L1 Coordination of the daily work (daily-coordinator)]\n\n';
const daemonHeader =
  '[MESSAGE FROM AGENT M2.2 Daemon client and device pairing (daemon-client)]\n\n';

function reply(id: string, minutes: number, value: string): AgentMessage {
  return { id, role: 'assistant', timestamp: at(minutes), contentBlocks: text(value) };
}

/** Two senders taking turns, as the audit's "4 updates L1 Coordination…" group did. */
export function createMixedSenderUpdateHistory(): AgentMessage[] {
  return [
    {
      id: 'mixed-question',
      role: 'user',
      timestamp: at(0),
      contentBlocks: text('Coordinate the daily work and keep me posted.'),
    },
    reply('mixed-answer', 1, 'L1 and M2.2 are on it. Their reports will land here.'),
    {
      id: 'mixed-l1-1',
      role: 'user',
      timestamp: at(2),
      metadata: coordinator,
      contentBlocks: text(
        coordinatorHeader +
          '## Summary\n\nDashboard copy is merged and the release notes are drafted.\n\n- Two tasks left for review',
      ),
    },
    reply('mixed-l1-1-reply', 3, 'Noted the merged dashboard copy.'),
    {
      id: 'mixed-m22-1',
      role: 'user',
      timestamp: at(661),
      metadata: daemonClient,
      contentBlocks: text(
        daemonHeader +
          '**Pairing works end to end on macOS.** Windows still needs the signed helper.',
      ),
    },
    reply('mixed-m22-1-reply', 662, 'Asked for the signed helper build.'),
    {
      id: 'mixed-m22-2',
      role: 'user',
      timestamp: at(673),
      metadata: daemonClient,
      contentBlocks: text(daemonHeader + 'Blocked: the pairing test needs a second machine.'),
    },
    reply('mixed-m22-2-reply', 674, 'Booked a second test machine for M2.2.'),
    {
      id: 'mixed-l1-2',
      role: 'user',
      timestamp: at(742),
      metadata: coordinator,
      contentBlocks: text(
        coordinatorHeader + 'Morning plan posted; three items need your decision.',
      ),
    },
    reply('mixed-l1-2-reply', 743, 'The three decisions are at the top of the plan.'),
  ];
}

/** Every update kind the audit named: PR wake, quoted hook, event bursts and an agent report. */
export function createUpdateKindsHistory(): AgentMessage[] {
  const reportData = {
    agentId: 'release-notes',
    agentName: 'Release notes',
    report: 'Release notes for 4.2 are ready for review.\n\nThey cover the pairing flow.',
  };
  const burst = Array.from({ length: 15 }, (_, index) =>
    index % 3 === 0
      ? {
          type: 'task:status-changed',
          data: { noteTitle: 'Task ' + (index + 1), newStatus: 'complete' },
        }
      : { type: 'file:changed', data: { path: `src/file-${index}.ts` } },
  );
  return [
    {
      id: 'kinds-question',
      role: 'user',
      timestamp: at(0),
      contentBlocks: text('Ship the 4.2 release.'),
    },
    reply('kinds-answer', 1, 'Watching the PR, the capture hook and the release notes.'),
    {
      id: 'kinds-pr',
      role: 'user',
      timestamp: at(5),
      metadata: {
        type: 'pr_monitor_wake',
        monitorId: 'pr-5378',
        repo: 'intent-hq/intent',
        prNumber: 5378,
        reason: 'changed',
      },
      contentBlocks: text(
        '[PR monitor intent-hq/intent#5378] 2 changes detected on "fix: keep the prompt cursor in place" (https://github.com/intent-hq/intent/pull/5378):\n- all checks passed (12)\n- new approval (0 → 1 approving)\n\nWhere the PR stands now:\n- checks: passing',
      ),
    },
    reply('kinds-pr-reply', 6, 'The cursor fix is approved and green.'),
    {
      id: 'kinds-pr-legacy',
      role: 'user',
      timestamp: at(7),
      metadata: {
        type: 'pr_monitor_wake',
        monitorId: 'pr-3769',
        repo: 'intent-hq/intent',
        prNumber: 3769,
        reason: 'changed',
      },
      contentBlocks: text('[PR monitor intent-hq/intent#3769] The PR changed.'),
    },
    reply('kinds-pr-legacy-reply', 8, 'Checked PR 3769.'),
    {
      id: 'kinds-hook',
      role: 'user',
      timestamp: at(9),
      metadata: {
        type: 'hook_wake',
        hookId: 'recovery-capture',
        hookName: '“Recovery screens CT capture”',
        reason: 'dispatched',
      },
      contentBlocks: text('Recovery screens CT capture finished: 14 of 14 shots match.'),
    },
    reply('kinds-hook-reply', 10, 'All recovery screens match.'),
    {
      id: 'kinds-burst',
      role: 'user',
      timestamp: at(11),
      metadata: {
        type: 'event_notification',
        eventCount: burst.length,
        eventTypes: burst.map((event) => event.type),
        events: burst,
      },
      contentBlocks: text('[WORKSPACE EVENTS] 15 events.'),
    },
    reply('kinds-burst-reply', 12, 'Five tasks finished; the file changes are theirs.'),
    {
      id: 'kinds-report',
      role: 'user',
      timestamp: at(13),
      metadata: {
        type: 'event_notification',
        eventCount: 1,
        eventTypes: ['agent:reportToParent'],
        events: [{ type: 'agent:reportToParent', data: reportData }],
      },
      contentBlocks: text(
        `[WORKSPACE EVENTS] Child agent Release notes (agent-0a1b2c3d-1111-2222-3333-444455556666) reported. Report: ${reportData.report}`,
      ),
    },
    reply('kinds-report-reply', 14, 'The release notes are ready.'),
  ];
}
