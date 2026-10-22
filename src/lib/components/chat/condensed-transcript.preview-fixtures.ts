import type { AgentMessage, QueuedMessage } from '$shared/types';

const timestamp = '2026-10-22T12:00:00.000Z';
export const condensedEventHistory: AgentMessage[] = [
  {
    id: 'human-request',
    role: 'user',
    timestamp,
    contentBlocks: [{ type: 'text', text: 'Review this change.' }],
  },
  {
    id: 'hook-update',
    role: 'user',
    timestamp,
    metadata: {
      type: 'hook_wake',
      hookId: 'build',
      hookName: 'Build result',
      reason: 'dispatched',
    },
    contentBlocks: [{ type: 'text', text: 'The build completed.' }],
  },
  {
    id: 'pr-update',
    role: 'user',
    timestamp,
    metadata: { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
    contentBlocks: [{ type: 'text', text: 'All checks passed.' }],
  },
  {
    id: 'agent-update',
    role: 'user',
    timestamp,
    metadata: { type: 'agent_message', fromAgentId: 'reviewer', fromAgentName: 'Reviewer' },
    contentBlocks: [{ type: 'text', text: 'Review is complete.' }],
  },
  {
    id: 'answer',
    role: 'assistant',
    timestamp: '2026-10-22T12:00:42.000Z',
    contentBlocks: [
      { type: 'tool_use', id: 'review-tool', name: 'view', input: { path: 'src/change.ts' } },
      { type: 'text', text: 'The change is ready.' },
    ],
  },
];

export const condensedEventQueue: QueuedMessage[] = [
  {
    id: 'queued-hook',
    content: 'The deployment check failed.',
    queuedAt: timestamp,
    position: 0,
    messageMetadata: {
      type: 'hook_wake',
      hookId: 'deploy',
      hookName: 'Deployment check',
      reason: 'failed',
    },
  },
  { id: 'queued-human', content: 'Keep my draft in the queue.', queuedAt: timestamp, position: 1 },
];
