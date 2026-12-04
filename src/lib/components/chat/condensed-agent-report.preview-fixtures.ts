import type { AgentMessage } from '$shared/types';
import { catalogNow } from '$lib/component-catalog/catalog-clock';

// Small stand-ins for workspace screenshots: the UI sandbox has no daemon to read files from.
const lightScreen =
  'data:image/png;base64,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';
const darkScreen =
  'data:image/png;base64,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';

const agentId = 'agent-5d1c0a3e-7b2f-4c8e-9a61-2f0d3b8e4c17';
const agentName = 'D1 Full visual redesign of the new app';
const report = [
  'The full workspace screen (Spec open, colour way B) is saved in light and dark at 1440 × 900, rendered at 2×. The Spec headline now balances to *"A first run that / takes one click"*, so "click" no longer sits alone.',
  '',
  `![Light](${lightScreen})`,
  `![Dark](${darkScreen})`,
  '',
  '- **Removed:** the repeated date and the task count.',
  '- **Aligned:** step-list icons and values use one size.',
  '',
  'Paths: `.intent/artifacts/redesign/r12/full-1440-light.png` and `.intent/artifacts/redesign/r12/full-1440-dark.png`',
].join('\n');

/**
 * A child's report wake as the daemon delivers it: the report rides both the report and idle
 * events. The parent's reply follows, settled or still streaming.
 */
export function createAgentReportHistory(
  reply: 'settled' | 'streaming' = 'settled',
): AgentMessage[] {
  const timestamp = '2026-12-03T23:40:22Z';
  const data = { agentId, agentName, completionReport: report, report };
  return [
    {
      id: 'agent-report-question',
      role: 'user',
      timestamp: '2026-12-03T23:30:00Z',
      contentBlocks: [{ type: 'text', text: 'Give me a single full workspace screen image.' }],
    },
    {
      id: 'agent-report-answer',
      role: 'assistant',
      timestamp: '2026-12-03T23:30:05Z',
      contentBlocks: [
        {
          type: 'text',
          text: 'D1 is rendering a sharp version in light and dark. I will post it when it arrives.',
        },
      ],
    },
    {
      id: 'agent-report-wake',
      role: 'user',
      timestamp,
      metadata: {
        type: 'event_notification',
        eventCount: 2,
        eventTypes: ['agent:reportToParent', 'agent:idle'],
        events: [
          { type: 'agent:reportToParent', timestamp, data },
          { type: 'agent:idle', data: { ...data, reason: 'queue_retraction', status: 'idle' } },
        ],
      },
      contentBlocks: [
        {
          type: 'text',
          text: `[WORKSPACE EVENTS] Child agent ${agentName} (${agentId}) completed. Report: ${report} NOTE: this wake consumed your one-shot watch on this agent — the watch is now retired.`,
        },
      ],
    },
    reply === 'settled'
      ? {
          id: 'agent-report-reply',
          role: 'assistant',
          timestamp: '2026-12-03T23:40:40Z',
          contentBlocks: [
            {
              type: 'text',
              text: 'Both screens are sharp now. The headline wraps as planned.\n\nNext I will ask D1 for the narrow layout.',
            },
          ],
        }
      : {
          id: 'agent-report-reply',
          role: 'assistant',
          timestamp: new Date(catalogNow() - 20_000).toISOString(),
          metadata: { firstChunkTime: catalogNow() - 20_000 },
          isStreaming: true,
          contentBlocks: [
            {
              type: 'tool_use',
              id: 'agent-report-read',
              name: 'view',
              input: { path: '.intent/artifacts/redesign/r12/full-1440-light.png' },
            },
            {
              type: 'tool_result',
              id: 'agent-report-read-result',
              tool_use_id: 'agent-report-read',
              output: 'Read.',
            },
            { type: 'text', text: 'Both screens are sharp now. Checking the narrow layout' },
          ],
        },
  ];
}
