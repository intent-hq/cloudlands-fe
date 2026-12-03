import type { AgentMessage } from '$shared/types';
import type { RequestConversationPresentation } from './request-conversation';

type RequestPresentation = RequestConversationPresentation['requests'][number];
type RequestConversationItem = RequestConversationPresentation['items'][number];
type RequestWatchPresentation = NonNullable<RequestConversationPresentation['watching']>[number];

export type RequestConversationPreviewState =
  'default' | 'waiting-on-you' | 'done' | 'late-update' | 'absorbed' | 'long';
interface RequestConversationPreview extends RequestConversationPresentation {
  requests: RequestPresentation[];
  items: RequestConversationItem[];
  watching: RequestWatchPresentation[];
}

// i18n-ignore (content from the supplied design reference, not application UI copy)
const message = (
  id: string,
  role: AgentMessage['role'],
  text: string,
  timestamp = '2026-11-06T12:00:00.000Z',
): AgentMessage => ({
  id,
  role,
  timestamp,
  contentBlocks: [{ type: 'text', text }],
});

const wake = (
  id: string,
  source: string,
  summary: string,
  timestamp: string,
  requestId = 'capture',
) => ({
  kind: 'wake' as const,
  id,
  requestId,
  source,
  summary,
  timestamp,
  message: {
    ...message(id, 'user', summary, timestamp),
    metadata: { type: 'agent_message', fromAgentId: 'export', fromAgentName: source },
  },
});

/** Explicit request ownership and states; no classification from the example prose. */
export function createRequestConversationPreview(
  state: RequestConversationPreviewState = 'default',
): RequestConversationPreview {
  const opening = message(
    'opening-answer',
    'assistant',
    'I’ve split this up. The screenshot agent is on the split button and the export agent is on click-through. I’ll restart your app once both land.',
    '2026-11-06T12:01:12.000Z',
  );
  opening.metadata = { duration_ms: 72_000 };
  opening.contentBlocks = [
    {
      type: 'thinking',
      text: 'Check the capture control and the dock click handler before delegating.',
    },
    {
      type: 'tool_use',
      id: 'capture-read',
      name: 'Read',
      input: { file_path: 'src/capture-mode.ts' },
    },
    {
      type: 'tool_result',
      id: 'capture-result',
      tool_use_id: 'capture-read',
      output: 'Capture control and dock bindings loaded.',
    },
    ...(opening.contentBlocks ?? []),
  ];
  const presentation: RequestConversationPreview = {
    activeRequestId: 'capture',
    requests: [
      {
        id: 'shortcuts',
        prompt: message('shortcuts', 'user', 'Add global prompt and recording shortcuts'),
        status: 'done',
        unreadUpdates: 1,
      },
      {
        id: 'capture',
        prompt: message(
          'capture',
          'user',
          'Give capture mode a stable split button, and fix the click-through on the dock.',
        ),
        status: 'in-progress',
        statusDetail: 'waiting for app restart',
      },
    ],
    items: [
      { kind: 'reply', id: 'opening-reply', requestId: 'capture', messages: [opening] },
      {
        ...wake(
          'quiet-review',
          'Export agent · message',
          'Review fixes in, 49 checks pass. Waiting on its type check.',
          '2026-11-06T12:02:02.000Z',
        ),
        state: 'status',
      },
      {
        ...wake(
          'quiet-typecheck',
          'Export agent · message',
          'Export agent is waiting on its type check',
          '2026-11-06T12:02:11.000Z',
        ),
        state: 'status',
      },
      {
        ...wake(
          'screenshot-finished',
          'Screenshot agent finished',
          'The split button is ready.',
          '2026-11-06T12:02:14.000Z',
        ),
        state: 'resolves',
        replyMessages: [
          message(
            'screenshot-answer',
            'assistant',
            'The split button is done and already merged into your app.',
            '2026-11-06T12:02:14.000Z',
          ),
        ],
      },
      {
        ...wake(
          'shortcut-update',
          'Shortcut agent finished',
          'The shortcuts are ready.',
          '2026-11-06T12:01:30.000Z',
          'shortcuts',
        ),
        state: 'resolves',
        replyMessages: [
          message(
            'shortcut-answer',
            'assistant',
            'Global prompt and recording shortcuts are ready.',
            '2026-11-06T12:01:30.000Z',
          ),
        ],
      },
    ],
    watching: [
      {
        id: 'restart',
        requestId: 'capture',
        kind: 'timer',
        label: 'dock-demo startup',
        detail: 'in 31s',
        state: 'pending',
      },
      {
        id: 'checks',
        requestId: 'capture',
        kind: 'subscription',
        label: 'PR #4123 checks',
        state: 'pending',
      },
    ],
  };
  const decision = (requestId: string): RequestConversationItem => ({
    ...wake(
      'edit-decision',
      'Export agent finished',
      'Choose which edit to keep.',
      '2026-11-06T12:02:19.000Z',
      requestId,
    ),
    state: 'needs-input',
    replyMessages: [
      message(
        'edit-question',
        'assistant',
        'Its change conflicts with an edit you made to dock-window.ts.\n\nKeep yours, or let it overwrite?',
        '2026-11-06T12:02:19.000Z',
      ),
    ],
    choices: [
      { id: 'keep', label: 'Keep my edit' },
      { id: 'overwrite', label: 'Let it overwrite' },
    ],
  });
  if (state === 'waiting-on-you') {
    presentation.requests[1].status = 'waiting-on-you';
    presentation.requests[1].statusDetail = undefined;
    presentation.items.push(decision('capture'));
    presentation.watching = [];
  } else if (state === 'done') {
    presentation.requests[1].status = 'done';
    presentation.requests[1].statusDetail = undefined;
    presentation.items.push({
      ...wake(
        'request-complete',
        'App restart completed',
        'Both changes are ready.',
        '2026-11-06T12:03:00.000Z',
      ),
      state: 'resolves',
      replyMessages: [
        message(
          'complete-answer',
          'assistant',
          'Both changes are merged, and your app has restarted with the new capture control and dock behavior.',
          '2026-11-06T12:03:00.000Z',
        ),
      ],
    });
    presentation.watching = presentation.watching.map((watch) => ({ ...watch, state: 'fired' }));
  } else if (state === 'late-update') {
    presentation.requests[0].status = 'waiting-on-you';
    presentation.items.push(decision('shortcuts'));
  } else if (state === 'absorbed') {
    presentation.items = [
      presentation.items[0],
      {
        ...wake(
          'absorbed-check',
          'Export agent finished',
          'The export check passed while this reply was in progress.',
          '2026-11-06T12:00:45.000Z',
        ),
        state: 'absorbed',
        replyId: 'opening-reply',
      },
      presentation.items[4],
    ];
  } else if (state === 'long') {
    presentation.items = [presentation.items[0], presentation.items[4]];
    opening.contentBlocks?.push({
      type: 'text',
      text: Array.from(
        { length: 16 },
        (_, i) =>
          `Review note ${i + 1}: the capture control stays stable while the dock forwards clicks correctly. The individual changes are being reviewed with the existing app behavior.`,
      ).join('\n\n'),
    });
  }
  return presentation;
}
