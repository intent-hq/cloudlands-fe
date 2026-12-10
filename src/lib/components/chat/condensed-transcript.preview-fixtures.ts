import type { AgentMessage, ContentBlock, QueuedMessage } from '$shared/types';
import { catalogNow } from '$lib/component-catalog/catalog-clock';

export function createCompletedWorkHistory(durationMs: number, toolCount: number): AgentMessage[] {
  const startedAt = Date.parse('2026-11-24T12:00:00.000Z');
  const operations = [
    { name: 'view', input: { path: 'src/conversation.ts' } },
    { name: 'grep', input: { query: 'response', path: 'src' } },
    {
      name: 'str_replace_editor',
      input: {
        command: 'str_replace',
        path: 'src/conversation.ts',
        old_str: 'previous',
        new_str: 'updated',
      },
    },
    { name: 'bash', input: { command: '/bin/bash -lc "pnpm test"' } },
  ];
  const contentBlocks: ContentBlock[] = [
    { type: 'thinking', text: 'Inspect the change, make the update, and verify the result.' },
  ];
  for (let index = 0; index < toolCount; index += 1) {
    const operation = operations[index % operations.length];
    const toolId = 'completed-work-tool-' + index;
    contentBlocks.push(
      { type: 'tool_use', id: toolId, name: operation.name, input: operation.input },
      { type: 'tool_result', id: toolId + '-result', tool_use_id: toolId, output: 'Completed.' },
    );
  }
  contentBlocks.push({ type: 'text', text: 'The update is ready. The checks passed.' });
  return [
    {
      id: 'completed-work-question',
      role: 'user',
      timestamp: new Date(startedAt).toISOString(),
      contentBlocks: [{ type: 'text', text: 'Review the change and run its checks.' }],
    },
    {
      id: 'completed-work-answer',
      role: 'assistant',
      timestamp: new Date(startedAt + durationMs).toISOString(),
      metadata: { duration_ms: durationMs },
      contentBlocks,
    },
  ];
}

/**
 * `endsInTool` stops on the in-flight tool call, so a grouped run is still streaming.
 * `split` delivers the turn as a settled provider message, a progress note and a live one.
 */
export function createLiveWorkHistory(
  toolCount: number,
  endsInTool = false,
  split = false,
): AgentMessage[] {
  const [question, answer] = createCompletedWorkHistory(125_000, toolCount);
  const startedAt = catalogNow() - 125_000;
  question.timestamp = new Date(startedAt).toISOString();
  answer.timestamp = new Date(startedAt).toISOString();
  answer.metadata = { ...answer.metadata, firstChunkTime: startedAt };
  if (split) {
    const settled = (answer.contentBlocks ?? []).slice(0, -1);
    return [
      question,
      { ...answer, id: 'working-settled', contentBlocks: settled },
      {
        ...answer,
        id: 'working-note',
        contentBlocks: [
          { type: 'text', text: 'Plan: one mockup page per direction with a shared base.' },
        ],
      },
      {
        ...answer,
        id: 'working-live',
        isStreaming: true,
        contentBlocks: [
          {
            type: 'tool_use',
            id: 'working-live-save',
            name: 'str_replace_editor',
            input: { command: 'create', path: 'mockups/r10.html', file_text: '<html></html>' },
          },
          {
            type: 'tool_result',
            id: 'working-live-save-result',
            tool_use_id: 'working-live-save',
            output: 'Created.',
          },
          {
            type: 'tool_use',
            id: 'working-current-tool',
            name: 'bash',
            input: { command: 'pnpm build' },
          },
        ],
      },
    ];
  }
  return [
    question,
    {
      ...answer,
      isStreaming: true,
      contentBlocks: [
        ...answer.contentBlocks!.slice(0, -1),
        {
          type: 'thinking',
          text: [
            'Locate the existing conversation renderer.',
            'Read the current work disclosure.',
            'Keep the elapsed clock attached to its source.',
            'Simplify the summary to a pie dial and time.',
            'Follow the most recent work as it arrives.',
            'Keep the original details available.',
            'Check the narrow conversation layout.',
            'Verify keyboard access to the full work trace.',
          ].join('\n'),
        },
        ...(toolCount > 0
          ? [
              {
                type: 'tool_use' as const,
                id: 'working-current-tool',
                name: 'workspace_api',
                input: { summary: 'Verify the updated conversation' },
              },
            ]
          : []),
        ...(endsInTool
          ? []
          : [
              {
                type: 'text' as const,
                text: 'I’ll trace the settings changes back to the existing notification rules and check the updated interface.',
              },
            ]),
      ],
    },
  ];
}

export function createInterruptedWorkHistory(
  durationMs: number,
  toolCount: number,
): AgentMessage[] {
  const [question, answer] = createLiveWorkHistory(toolCount);
  return [
    question,
    {
      ...answer,
      isStreaming: false,
      timestamp: new Date(new Date(question.timestamp).getTime() + durationMs).toISOString(),
      metadata: {
        duration_ms: durationMs,
        interrupted: true,
        stopReason: 'interrupted',
        interruptReason: 'preempted_by_message',
        interruptedBy: { kind: 'agent', name: 'Store and deliver weekly email per alert' },
      },
    },
  ];
}

const timestamp = '2026-10-22T12:00:00.000Z';
export const taskEventHistory: AgentMessage[] = [
  {
    id: 'task-update-question',
    role: 'user',
    timestamp,
    contentBlocks: [{ type: 'text', text: 'Review the current task updates.' }],
  },
  {
    id: 'task-snapshot-event',
    role: 'user',
    timestamp: '2026-10-22T12:01:00.000Z',
    metadata: {
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['task:updated'],
      events: [
        {
          type: 'task:updated',
          timestamp: '2026-10-22T12:01:00.000Z',
          actor: { type: 'system', name: 'System' },
          data: {
            workspaceId: 'chat-panel-operational-geometry',
            tasks: [
              { id: 'email-task', title: 'Simplify the issue alert email', status: 'complete' },
            ],
            removedIds: [],
          },
        },
      ],
    },
    contentBlocks: [{ type: 'text', text: '[WORKSPACE EVENTS] Task updated.' }],
  },
  {
    id: 'task-snapshot-response',
    role: 'assistant',
    timestamp: '2026-10-22T12:01:01.000Z',
    contentBlocks: [{ type: 'text', text: 'The email update is ready for review.' }],
  },
  {
    id: 'task-transition-event',
    role: 'user',
    timestamp: '2026-10-22T12:02:00.000Z',
    metadata: {
      type: 'event_notification',
      eventCount: 1,
      eventTypes: ['task:status-changed'],
      events: [
        {
          type: 'task:status-changed',
          timestamp: '2026-10-22T12:02:00.000Z',
          actor: { type: 'agent', name: 'Browser reviewer' },
          data: {
            noteId: 'browser-task',
            noteTitle: 'Exercise alert delivery settings in the browser',
            previousStatus: 'in_progress',
            newStatus: 'review_required',
          },
        },
      ],
    },
    contentBlocks: [{ type: 'text', text: '[WORKSPACE EVENTS] Task status changed.' }],
  },
  {
    id: 'task-transition-response',
    role: 'assistant',
    timestamp: '2026-10-22T12:02:01.000Z',
    contentBlocks: [{ type: 'text', text: 'The browser checks are ready for review.' }],
  },
];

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

export const condensedResponseHistory: AgentMessage[] = [
  {
    id: 'response-question',
    role: 'user',
    timestamp: '2026-10-21T23:58:00.000Z',
    contentBlocks: [{ type: 'text', text: 'Finish the change and watch its checks.' }],
  },
  {
    id: 'response-initial',
    role: 'assistant',
    timestamp: '2026-10-21T23:58:30.000Z',
    metadata: { duration_ms: 30_000 },
    contentBlocks: [
      { type: 'text', text: 'I am reading the existing change.' },
      { type: 'tool_use', id: 'initial-read', name: 'view', input: { path: 'src/change.ts' } },
      { type: 'tool_result', id: 'initial-result', tool_use_id: 'initial-read', output: 'Read.' },
      { type: 'text', text: 'The change is ready; checks are running.' },
    ],
  },
  {
    id: 'response-hook',
    role: 'user',
    timestamp: '2026-10-22T00:01:00.000Z',
    metadata: {
      type: 'hook_wake',
      hookId: 'response-build',
      hookName: 'Build',
      reason: 'dispatched',
    },
    contentBlocks: [{ type: 'text', text: 'Build completed.' }],
  },
  {
    id: 'response-progress',
    role: 'assistant',
    timestamp: '2026-10-22T00:01:10.000Z',
    metadata: { duration_ms: 10_000 },
    contentBlocks: [{ type: 'text', text: 'The build passed; review is still running.' }],
  },
  {
    id: 'response-review',
    role: 'user',
    timestamp: '2026-10-22T00:02:00.000Z',
    metadata: { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
    contentBlocks: [{ type: 'text', text: 'Review completed.' }],
  },
  {
    id: 'response-final',
    role: 'assistant',
    timestamp: '2026-10-22T00:02:20.000Z',
    metadata: { duration_ms: 20_000 },
    contentBlocks: [
      { type: 'text', text: '<group:Review>Confirm the last check.' },
      { type: 'tool_use', id: 'final-read', name: 'view', input: { path: 'src/result.ts' } },
      {
        type: 'text',
        text: '</group><group:Answer>All checks passed. Ready for your review.</group>',
      },
    ],
  },
];

export const condensedNextResponse: AgentMessage[] = [
  {
    id: 'response-next-question',
    role: 'user',
    timestamp: '2026-10-22T00:05:00.000Z',
    contentBlocks: [{ type: 'text', text: 'Explain the result.' }],
  },
  {
    id: 'response-next-answer',
    role: 'assistant',
    timestamp: '2026-10-22T00:05:15.000Z',
    contentBlocks: [
      { type: 'tool_use', id: 'explain-read', name: 'view', input: { path: 'src/result.ts' } },
      { type: 'text', text: 'The result includes both changes.' },
    ],
  },
];

export function createNotificationWorkHistory(
  pending: boolean,
  endsInTool = false,
): AgentMessage[] {
  const [, work] = createLiveWorkHistory(4, endsInTool);
  const trigger: AgentMessage = {
    ...condensedResponseHistory.at(-2)!,
    metadata: {
      type: 'agent_message',
      fromAgentId: 'notification-reviewer',
      fromAgentName: 'Store and deliver weekly email per alert',
    },
  };
  return [
    ...condensedResponseHistory.slice(0, -2),
    trigger,
    ...(pending ? [] : [{ ...work, id: 'notification-live-reply' }]),
  ];
}

export function createOlderUpdateHistory(): AgentMessage[] {
  return [
    ...condensedResponseHistory,
    ...['Delivery check', 'Settings check'].flatMap((name, index): AgentMessage[] => [
      {
        id: 'older-preview-trigger-' + index,
        role: 'user',
        timestamp: '2026-10-22T00:03:00.000Z',
        metadata: { type: 'hook_wake', hookId: 'older-preview-' + index, hookName: name },
        contentBlocks: [{ type: 'text', text: name }],
      },
      {
        id: 'older-preview-reply-' + index,
        role: 'assistant',
        timestamp: '2026-10-22T00:03:01.000Z',
        contentBlocks: [{ type: 'text', text: 'The result is ready for review.' }],
      },
    ]),
  ];
}

/** Consecutive sources, retained failure history, and a later return to the same PR. */
export function createCoalescedUpdateHistory(): AgentMessage[] {
  const inputs = [
    ...[0, 1, 2].map(() => ({ type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 })),
    ...[0, 1].map(() => ({
      type: 'hook_wake',
      hookId: 'grouped-hook',
      hookName: 'Deployment check',
    })),
    ...['failed', 'succeeded'].map((outcome) => ({
      type: 'script_monitor_wake',
      source: 'system',
      scriptId: 'grouped-script',
      scriptName: 'Build and verify the complete conversation interface',
      workspaceId: 'chat-panel-operational-geometry',
      runId: 'run-' + outcome,
      monitorId: 'monitor-' + outcome,
      reason: 'finished',
      result: { outcome, exitCode: outcome === 'failed' ? 1 : 0, stoppedAt: timestamp },
    })),
    ...[0, 1].map(() => ({
      type: 'agent_message',
      fromAgentId: 'grouped-reviewer',
      fromAgentName: 'Review the conversation and preserve every original update',
    })),
    { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
  ];
  return [
    condensedEventHistory[0],
    {
      id: 'coalesced-human-answer',
      role: 'assistant',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'The change is ready; I am watching the checks.' }],
    },
    ...inputs.flatMap((metadata, index): AgentMessage[] => [
      {
        id: 'coalesced-trigger-' + index,
        role: 'user',
        timestamp,
        metadata,
        contentBlocks: [{ type: 'text', text: 'Delivered update ' + (index + 1) }],
      },
      {
        id: 'coalesced-reply-' + index,
        role: 'assistant',
        timestamp,
        contentBlocks: [{ type: 'text', text: 'Response to update ' + (index + 1) }],
      },
    ]),
  ];
}

/** A sub-agent's transcript: parent messages are requests; other inputs stay updates. */
export const delegatedParentAgentId = 'daily-coordinator';

export function createDelegatedRequestHistory(): AgentMessage[] {
  const parent = {
    type: 'agent_message',
    fromAgentId: delegatedParentAgentId,
    fromAgentName: 'L1 Coordination of the daily work',
  };
  const header = '[MESSAGE FROM AGENT L1 Coordination of the daily work (daily-coordinator)]\n\n';
  const [, work] = createCompletedWorkHistory(180_000, 6);
  const at = (seconds: number) => new Date(Date.parse(timestamp) + seconds * 1000).toISOString();
  const text = (value: string) => [{ type: 'text' as const, text: value }];
  const reply = (id: string, seconds: number, value: string): AgentMessage => ({
    id,
    role: 'assistant',
    timestamp: at(seconds),
    contentBlocks: text(value),
  });
  return [
    {
      id: 'delegated-brief',
      role: 'user',
      timestamp: at(0),
      metadata: parent,
      contentBlocks: text(
        header +
          [
            'Summarize the overnight support tickets by product area, and flag anything that blocks a customer.',
            'Work through these in order:',
            [
              '1. Group duplicate reports of the same problem into one item and link every ticket in it, including the ones that were closed overnight.',
              '2. Draft replies for the three oldest open tickets. Keep each reply under 120 words and match the tone of the existing thread.',
              '3. Note any ticket that mentions billing, data loss, or a security concern at the top of the summary.',
              '4. Check the ticket view below against the current queue before you post anything.',
              '5. Post the summary to the support channel and report back with the link.',
            ].join('\n'),
            '![Ticket view](/favicon.png)',
            'Keep the summary short enough to read on a phone.',
          ].join('\n\n'),
      ),
    },
    { ...work, id: 'delegated-work', timestamp: at(180) },
    {
      id: 'delegated-hook',
      role: 'user',
      timestamp: at(200),
      metadata: { type: 'hook_wake', hookId: 'ticket-sync', hookName: 'Ticket sync' },
      contentBlocks: text('Ticket sync finished. 4 new tickets.'),
    },
    reply(
      'delegated-hook-reply',
      210,
      [
        'The four new tickets are in the summary.',
        'Two of them report the same failed renewal for one customer, a day apart. The newer ticket has the clearer description, so it stays open and the older one now links to it.',
        'One is a locked account after a password reset. It blocks the customer, so it is at the top of the summary with its owner.',
        'The last one is a feature request. It is listed under product feedback and does not need a reply today.',
        'The summary now covers every ticket opened since midnight.',
      ].join('\n\n'),
    ),
    {
      id: 'delegated-follow-up-1',
      role: 'user',
      timestamp: at(240),
      metadata: parent,
      contentBlocks: text(header + 'Also include tickets tagged billing.'),
    },
    reply('delegated-follow-up-1-reply', 260, 'Billing tickets are now in the summary.'),
    {
      id: 'delegated-peer-report',
      role: 'user',
      timestamp: at(280),
      metadata: {
        type: 'agent_message',
        fromAgentId: 'billing-helper',
        fromAgentName: 'Billing audit',
      },
      contentBlocks: text('Two billing tickets are duplicates.'),
    },
    reply('delegated-peer-report-reply', 290, 'Merged the duplicate billing tickets.'),
    {
      id: 'delegated-follow-up-2',
      role: 'user',
      timestamp: at(300),
      metadata: parent,
      contentBlocks: text(header + 'Send the drafts to the support lead.'),
    },
    reply('delegated-follow-up-2-reply', 320, 'The drafts are with the support lead.'),
    {
      id: 'delegated-human',
      role: 'user',
      timestamp: at(340),
      contentBlocks: text('Which of these tickets block a customer right now?'),
    },
    reply(
      'delegated-human-reply',
      360,
      'Two tickets block customers: the failed renewal and a locked account after a password reset.',
    ),
  ];
}

/** A long update list; one update carries a long reply to read inside. */
export function createManyUpdatesHistory(count = 31): AgentMessage[] {
  const longReply = Array.from(
    { length: 12 },
    (_, index) =>
      `Paragraph ${index + 1}: the reviewer checked the mockups against the shared base and noted spacing, contrast and copy for the next pass.`,
  ).join('\n\n');
  return [
    condensedEventHistory[0],
    {
      id: 'many-updates-answer',
      role: 'assistant',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'The prototypes are out for review.' }],
    },
    ...Array.from({ length: count }, (_, index): AgentMessage[] => [
      {
        id: 'many-trigger-' + index,
        role: 'user',
        timestamp,
        metadata: {
          type: 'agent_message',
          fromAgentId: 'many-reviewer-' + (index % 3),
          fromAgentName: ['RP Prototype design reviewer', 'Copy reviewer', 'Contrast check'][
            index % 3
          ],
        },
        contentBlocks: [{ type: 'text', text: 'Review ' + (index + 1) }],
      },
      {
        id: 'many-reply-' + index,
        role: 'assistant',
        timestamp,
        contentBlocks: [
          { type: 'text', text: index === 15 ? longReply : 'Noted review ' + (index + 1) + '.' },
        ],
      },
    ]).flat(),
    // A later request follows the list, so its end can scroll past the pinned copy.
    {
      id: 'many-updates-next-question',
      role: 'user',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'Summarize what the reviewers asked for.' }],
    },
    {
      id: 'many-updates-next-answer',
      role: 'assistant',
      timestamp,
      contentBlocks: [
        {
          type: 'text',
          text: Array.from(
            { length: 30 },
            (_, index) =>
              `${index + 1}. Tighten spacing, raise contrast and shorten copy on mockup ${index + 1}.`,
          ).join('\n'),
        },
      ],
    },
  ];
}

/** The reader's first prompt replaced by a long, markdown-shaped brief. */
export function withLongPrompt(history: AgentMessage[]): AgentMessage[] {
  const text = [
    'Redesign the conversation view so long agent work reads as one answer instead of a wall of tool output.',
    'Keep these constraints:',
    [
      '- The setting-off view stays identical to main, row for row.',
      '- Worked rows fold every tool call, reasoning block and intermediate message into one line with a duration.',
      '- Opening a Worked row shows the work in place, without moving the reply below it.',
      '- Updates from hooks, PR monitors and other agents collect into one row above the reply.',
    ].join('\n'),
    'When you are done, capture before and after screenshots in both themes at 720 and 380 pixels wide, and post them in the task note with a short summary of what changed.',
    'If anything in the existing tests contradicts this, stop and ask before changing the test.',
  ].join('\n\n');
  const [question, ...rest] = history;
  return [{ ...question, contentBlocks: [{ type: 'text', text }] }, ...rest];
}

/**
 * A request whose earlier update already answered it (that closing answer
 * surfaces) while a newer update from the same agent is still streaming.
 */
export function createSurfacedStreamingHistory(): AgentMessage[] {
  const from = {
    type: 'agent_message',
    fromAgentId: 'page-builder',
    fromAgentName: 'Page build',
  };
  return [
    {
      id: 'surfaced-question',
      role: 'user',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'Order the sections top to bottom.' }],
    },
    {
      id: 'surfaced-ack',
      role: 'assistant',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'I asked the page builder to reorder them.' }],
    },
    {
      id: 'surfaced-trigger-done',
      role: 'user',
      timestamp,
      metadata: from,
      contentBlocks: [{ type: 'text', text: 'Ordering finished.' }],
    },
    {
      id: 'surfaced-closing-answer',
      role: 'assistant',
      timestamp,
      contentBlocks: [
        {
          type: 'text',
          text: 'The top-to-bottom ordering is done: hero, film strip, pricing, then the footer.',
        },
      ],
    },
    {
      id: 'surfaced-trigger-live',
      role: 'user',
      timestamp,
      metadata: from,
      contentBlocks: [{ type: 'text', text: 'Film strip build started.' }],
    },
    {
      id: 'surfaced-live-reply',
      role: 'assistant',
      timestamp,
      isStreaming: true,
      contentBlocks: [
        { type: 'text', text: 'The page builder is rendering the film strip next.' },
        {
          type: 'tool_use',
          id: 'surfaced-live-save',
          name: 'str_replace_editor',
          input: { command: 'create', path: 'scripts/film.mjs', file_text: 'export {};' },
        },
      ],
    },
  ];
}

/** One update with a written reply. */
export function createSingleUpdateHistory(): AgentMessage[] {
  return [
    condensedEventHistory[0],
    {
      id: 'single-answer',
      role: 'assistant',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'I am watching the build.' }],
    },
    {
      id: 'single-trigger',
      role: 'user',
      timestamp,
      metadata: {
        type: 'agent_message',
        fromAgentId: 'single-reviewer',
        fromAgentName: 'RP Prototype design reviewer',
      },
      contentBlocks: [{ type: 'text', text: 'Spacing review is attached.' }],
    },
    {
      id: 'single-reply',
      role: 'assistant',
      timestamp,
      contentBlocks: [{ type: 'text', text: 'Noted the spacing review.' }],
    },
  ];
}
