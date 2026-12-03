import { describe, expect, it } from 'vitest';
import type { AgentMessage } from '$shared/types';
import { collectSearchRanges, findChatSearchMatches } from '../chat-search';

const assistant = (
  id: string,
  contentBlocks: AgentMessage['contentBlocks'],
  isStreaming = false,
): AgentMessage => ({
  id,
  role: 'assistant',
  timestamp: '2026-01-01T00:00:00.000Z',
  contentBlocks,
  isStreaming,
});

describe('chat search utilities', () => {
  it.each([
    { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
    { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
    { type: 'agent_message', fromAgentId: 'reviewer', fromAgentName: 'Reviewer' },
  ])('addresses collapsed automatic message details ($type)', (metadata) => {
    const message: AgentMessage = {
      id: 'automatic',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      metadata,
      contentBlocks: [{ type: 'text', text: 'Searchable wake detail.' }],
    };
    expect(findChatSearchMatches([message], 'wake detail', new Map())).toEqual([
      {
        messageId: 'automatic',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'automatic',
        blockPath: '',
        disclosurePath: ['automatic'],
      },
    ]);
  });

  it.each([false, true])(
    'reveals condensed activity text with stable paths (streaming: %s)',
    (isStreaming) => {
      const message = assistant(
        'condensed',
        [
          { type: 'text', text: 'Earlier needle.' },
          { type: 'tool_use', id: 'call', name: 'view' },
          { type: 'thinking', text: 'Thinking needle.' },
          { type: 'text', text: 'Final needle.' },
        ],
        isStreaming,
      );
      const matches = findChatSearchMatches([message], 'needle', new Map(), null, {
        collapseToolRuns: true,
      });
      expect(
        matches.map(({ blockPath, disclosurePath }) => ({ blockPath, disclosurePath })),
      ).toEqual([
        { blockPath: 'b:0:c:0', disclosurePath: ['group:b:0'] },
        { blockPath: 'b:0:c:2', disclosurePath: ['group:b:0', 'thinking:b:0:c:2'] },
        { blockPath: 'b:1', disclosurePath: [] },
      ]);
    },
  );

  it('indexes completed response group text with the disclosure path needed to reveal it', () => {
    const message = assistant('assistant-1', [
      { type: 'text', text: '<group:Completed>visible summary' },
      { type: 'text', text: 'hidden detail</group>' },
    ]);

    expect(findChatSearchMatches([message], 'hidden', new Map())).toEqual([
      {
        messageId: 'assistant-1',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'assistant-1',
        blockPath: 'b:0:c:1',
        disclosurePath: ['group:b:0'],
      },
    ]);
    expect(
      findChatSearchMatches([message], 'summary', new Map([['assistant-1', 'turn-1']])),
    ).toEqual([
      {
        messageId: 'assistant-1',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'turn-1',
        blockPath: 'b:0:c:0',
        disclosurePath: ['group:b:0'],
      },
    ]);
  });

  it('indexes every visible child in a live response group without a disclosure path', () => {
    const message = assistant(
      'assistant-live',
      [
        { type: 'text', text: '<group:Live>visible earlier detail' },
        { type: 'text', text: 'current live detail' },
        { type: 'tool_result', tool_use_id: 'tool-1', output: 'not a visible row' },
      ],
      true,
    );

    expect(findChatSearchMatches([message], 'earlier', new Map())).toEqual([
      {
        messageId: 'assistant-live',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'assistant-live',
        blockPath: 'b:0:c:0',
        disclosurePath: [],
      },
    ]);
    expect(findChatSearchMatches([message], 'current live', new Map())).toEqual([
      {
        messageId: 'assistant-live',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'assistant-live',
        blockPath: 'b:0:c:1',
        disclosurePath: [],
      },
    ]);
  });

  it('provides a disclosure path for counted thinking inside a live group', () => {
    const message = assistant(
      'live-thinking',
      [
        { type: 'text', text: '<group:Inspection>' },
        { type: 'thinking', text: 'Completed searchable thought.' },
        { type: 'tool_use', id: 'later-tool', name: 'view', input: {} },
      ],
      true,
    );
    expect(findChatSearchMatches([message], 'searchable thought', new Map())[0]).toMatchObject({
      blockPath: 'b:0:c:0',
      disclosurePath: ['thinking:b:0:c:0'],
    });
  });

  it('indexes live adjacent text while excluding reasoning history', () => {
    const message = assistant(
      'assistant-adjacent-preview',
      [
        {
          type: 'thinking',
          text: '**Hidden predecessor reasoning**\n\n**Rendered group title**',
        },
        {
          type: 'text',
          text: '<group:Prepping>Rendered adjacent description',
        },
      ],
      true,
    );

    expect(findChatSearchMatches([message], 'adjacent description', new Map())).toHaveLength(1);
    expect(findChatSearchMatches([message], 'Hidden predecessor', new Map())).toEqual([]);
  });

  it('excludes the alternate reasoning description and history while collapsed', () => {
    const blocks = [
      { type: 'text', text: '<group:Prepping>hidden group description' },
      { type: 'thinking', text: 'Reasoning\n\nhidden first reasoning body' },
      { type: 'thinking', text: 'Planning clarification\n\nhidden later reasoning body' },
      { type: 'text', text: '</group:Prepping>visible final prose' },
    ] as AgentMessage['contentBlocks'];

    expect(
      findChatSearchMatches([assistant('alternate-complete', blocks)], 'hidden', new Map()),
    ).toEqual([]);
    expect(
      findChatSearchMatches([assistant('alternate-complete', blocks)], 'visible final', new Map()),
    ).toHaveLength(1);
  });

  it('indexes completed headingless reasoning inline without disclosure state', () => {
    const message = assistant('inline-headingless', [
      {
        type: 'thinking',
        text: 'Inline headingless search target remains visible without opening anything.',
      },
      { type: 'text', text: '<group:Prepping>Visible inline description.' },
      { type: 'thinking', text: 'Later inline reasoning stays visible in source order.' },
      { type: 'text', text: '</group:Prepping>Visible final prose.' },
    ]);

    expect(findChatSearchMatches([message], 'headingless search target', new Map())).toEqual([
      {
        messageId: 'inline-headingless',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'inline-headingless',
        blockPath: 'b:0:c:1',
        disclosurePath: [],
      },
    ]);
  });

  it('reveals meaningfully titled completed reasoning while preserving generic exclusions', () => {
    const message = assistant('titled-reasoning', [
      { type: 'text', text: '<group:Prepping>Visible titled description.' },
      {
        type: 'thinking',
        text: 'Model-derived reasoning title\n\nHidden titled reasoning search target.',
      },
      { type: 'text', text: '</group:Prepping>Visible final prose.' },
    ]);

    expect(findChatSearchMatches([message], 'titled reasoning search target', new Map())).toEqual([
      {
        messageId: 'titled-reasoning',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'titled-reasoning',
        blockPath: 'b:0:c:1',
        disclosurePath: ['group:b:0'],
      },
    ]);
  });

  it('indexes collapsed standalone reasoning with its own disclosure path (#4336)', () => {
    const message = assistant('standalone-reasoning', [
      {
        type: 'thinking',
        text: 'Standalone reasoning title\n\nStandalone collapsed probe phrase, probe again.',
      },
      { type: 'text', text: 'Visible final probe prose.' },
    ]);

    expect(findChatSearchMatches([message], 'probe', new Map())).toEqual([
      {
        messageId: 'standalone-reasoning',
        matchIndexInMessage: 0,
        occurrenceInBlock: 0,
        turnKey: 'standalone-reasoning',
        blockPath: 'b:0',
        disclosurePath: ['thinking:b:0'],
      },
      {
        messageId: 'standalone-reasoning',
        matchIndexInMessage: 1,
        occurrenceInBlock: 1,
        turnKey: 'standalone-reasoning',
        blockPath: 'b:0',
        disclosurePath: ['thinking:b:0'],
      },
      {
        messageId: 'standalone-reasoning',
        matchIndexInMessage: 2,
        occurrenceInBlock: 0,
        turnKey: 'standalone-reasoning',
        blockPath: 'b:1',
        disclosurePath: [],
      },
    ]);
  });

  it('does not index exact delivery notes on user messages', () => {
    const note =
      '[SYSTEM NOTE] This message was queued at 2026-01-01T00:00:00Z and waited 8s before delivery.';
    const message: AgentMessage = {
      id: 'user-queued',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: `Visible prompt\n\n${note}` }],
      metadata: { queueInfo: { queuedAt: '2026-01-01T00:00:00Z', waitedMs: 8_000 } },
    };

    expect(findChatSearchMatches([message], 'Visible', new Map())).toHaveLength(1);
    expect(findChatSearchMatches([message], 'queued at', new Map())).toEqual([]);
  });

  it('preserves ordinary text, event exclusions, and suggested-prompt cleanup', () => {
    const ordinary = assistant('assistant-ordinary', [
      {
        type: 'text',
        text: 'Searchable prose.\n\n<!-- suggested-prompts\nHidden suggested action\n-->',
      },
    ]);
    const event: AgentMessage = {
      id: 'user-event',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: 'Hidden event payload' }],
      metadata: { type: 'event_notification' },
    };
    const workspaceEvents: AgentMessage = {
      id: 'user-workspace-events',
      role: 'user',
      timestamp: '2026-01-01T00:00:00.000Z',
      contentBlocks: [{ type: 'text', text: '[WORKSPACE EVENTS] Hidden workspace payload' }],
    };

    expect(findChatSearchMatches([ordinary], 'Searchable prose', new Map())).toHaveLength(1);
    expect(findChatSearchMatches([ordinary], 'Hidden suggested action', new Map())).toEqual([]);
    expect(findChatSearchMatches([event], 'Hidden event payload', new Map())).toEqual([]);
    expect(findChatSearchMatches([workspaceEvents], 'Hidden workspace payload', new Map())).toEqual(
      [],
    );
  });

  it('creates a range for a match spanning multiple text nodes', () => {
    const element = document.createElement('div');
    element.innerHTML = '<span>cross</span><span>node</span><input value="ignored" />';
    const ranges = collectSearchRanges(element, 'crossnode');

    expect(ranges).toHaveLength(1);
    expect(ranges[0].toString()).toBe('crossnode');
  });
});

describe('chat search with collapsed tool runs', () => {
  const message = assistant('assistant-runs', [
    { type: 'tool_use', id: 'tool-a', name: 'view', input: {} },
    { type: 'tool_use', id: 'tool-b', name: 'view', input: {} },
    { type: 'tool_result', tool_use_id: 'orphan', output: 'orphan needle output' },
    { type: 'text', text: 'prose needle after the run' },
  ] as AgentMessage['contentBlocks']);

  it('indexes prose at the post-collapse block path the renderer uses', () => {
    const [plain] = findChatSearchMatches([message], 'prose needle', new Map());
    const [collapsed] = findChatSearchMatches([message], 'prose needle', new Map(), null, {
      collapseToolRuns: true,
    });
    expect(plain.blockPath).toBe('b:3');
    expect(collapsed.blockPath).toBe('b:2');
    expect(collapsed.disclosurePath).toEqual([]);
  });

  it('keeps a standalone tool result outside the collapsed run, like the renderer', () => {
    const [match] = findChatSearchMatches([message], 'orphan needle', new Map(), null, {
      collapseToolRuns: true,
    });
    expect(match.blockPath).toBe('b:1');
    expect(match.disclosurePath).toEqual([]);
  });

  it('ignores wizard-only question blocks the renderer strips, so runs line up', () => {
    const withQuestion = assistant('assistant-question', [
      { type: 'tool_use', id: 'tool-a', name: 'view', input: {} },
      {
        type: 'resource',
        resource: {
          uri: 'intent://question/q-1',
          mimeType: 'application/vnd.intent.question+json',
        },
      },
      { type: 'tool_use', id: 'tool-b', name: 'view', input: {} },
      { type: 'text', text: 'prose needle' },
    ] as AgentMessage['contentBlocks']);
    const [match] = findChatSearchMatches([withQuestion], 'prose needle', new Map(), null, {
      collapseToolRuns: true,
    });
    expect(match.blockPath).toBe('b:1');
  });
});

describe('chat search with collapsed intermediate output', () => {
  const message = assistant('assistant-fold', [
    { type: 'text', text: 'early needle note' },
    { type: 'tool_use', id: 'tool-a', name: 'view', input: {} },
    { type: 'tool_result', tool_use_id: 'tool-a', output: 'ok' },
    { type: 'text', text: 'final needle reply' },
  ] as AgentMessage['contentBlocks']);
  const fold = { collapseIntermediateOutput: true };

  it('opens the fold before revealing a match in the folded work', () => {
    const [early, final] = findChatSearchMatches([message], 'needle', new Map(), null, fold);
    expect(early.blockPath).toBe('b:0');
    expect(early.disclosurePath).toEqual(['turn-fold']);
    expect(final.blockPath).toBe('b:3');
    expect(final.disclosurePath).toEqual([]);
  });

  it('puts the fold ahead of an inner group disclosure', () => {
    const grouped = assistant('assistant-fold-group', [
      { type: 'text', text: '<group:Working>grouped needle' },
      { type: 'tool_use', id: 'tool-a', name: 'view', input: {} },
      { type: 'text', text: '</group>' },
      { type: 'text', text: 'Done.' },
    ] as AgentMessage['contentBlocks']);
    const [match] = findChatSearchMatches([grouped], 'grouped needle', new Map(), null, fold);
    expect(match.disclosurePath).toEqual(['turn-fold', 'group:b:0']);
  });

  it('adds no fold while streaming or when the setting is off', () => {
    const streaming = { ...message, isStreaming: true };
    expect(
      findChatSearchMatches([streaming], 'early', new Map(), null, fold)[0].disclosurePath,
    ).toEqual([]);
    expect(findChatSearchMatches([message], 'early', new Map())[0].disclosurePath).toEqual([]);
  });
});

describe('chat search block paths follow the shared renderer preparation', () => {
  const view = { type: 'tool_use', id: 'tool-a', name: 'view', input: {} };
  const inlineVideo = { type: 'file', data: 'bXA0', mimeType: 'video/mp4', fileName: 'demo.mp4' };

  it('skips empty and suggested-prompts-only text the renderer drops', () => {
    const message = assistant('assistant-empty-text', [
      { type: 'text', text: '   ' },
      view,
      { type: 'text', text: '<!-- suggested-prompts\nDo the thing.\n-->' },
      { type: 'tool_use', id: 'tool-b', name: 'view', input: {} },
      { type: 'text', text: 'prose needle' },
    ] as AgentMessage['contentBlocks']);
    const [match] = findChatSearchMatches([message], 'prose needle', new Map());
    expect(match.blockPath).toBe('b:2');
  });

  it('counts a repeated video once, like the renderer', () => {
    const message = assistant('assistant-videos', [
      inlineVideo,
      { ...inlineVideo },
      { type: 'text', text: 'prose needle' },
    ] as AgentMessage['contentBlocks']);
    const [match] = findChatSearchMatches([message], 'prose needle', new Map());
    expect(match.blockPath).toBe('b:1');
  });

  it('counts a duplicated resource card once, like the renderer', () => {
    const card = {
      type: 'resource',
      resource: {
        uri: 'intent-card://generic/1',
        name: 'Generic',
        mimeType: 'application/vnd.intent.other+json',
        text: JSON.stringify({ a: 1 }),
      },
    };
    const message = assistant('assistant-resources', [
      card,
      { ...card },
      { type: 'text', text: 'prose needle' },
    ] as AgentMessage['contentBlocks']);
    const [match] = findChatSearchMatches([message], 'prose needle', new Map());
    expect(match.blockPath).toBe('b:1');
  });

  it('drops the superseded tool_use skeleton, like the renderer', () => {
    const message = assistant('assistant-skeleton', [
      view,
      { type: 'text', text: 'first needle' },
      { ...view, input: { path: 'a.ts' } },
      { type: 'text', text: 'second needle' },
    ] as AgentMessage['contentBlocks']);
    expect(
      findChatSearchMatches([message], 'needle', new Map()).map((match) => match.blockPath),
    ).toEqual(['b:0', 'b:2']);
  });
});
