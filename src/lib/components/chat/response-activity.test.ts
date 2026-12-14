import { describe, expect, it } from 'vitest';
import type { AgentMessage, ContentBlock } from '$shared/types';
import { groupMessageBlocks } from './operational-run-collapse';
import { getResponseActivity, getResponseVisibleLeaves } from './response-activity';

const text = (text: string): ContentBlock => ({ type: 'text', text });
const tool = (id: string): ContentBlock => ({ type: 'tool_use', id, name: 'view' });
const assistant = (
  id: string,
  contentBlocks: ContentBlock[],
  isStreaming = false,
): AgentMessage => ({
  id,
  role: 'assistant',
  contentBlocks,
  isStreaming,
  timestamp: '2026-10-22T00:00:00Z',
});

describe('response activity across assistant messages', () => {
  it('partitions original sources and hidden work at every wake, including empty wakes', () => {
    const wake = (id: string): AgentMessage => ({
      id,
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: id, hookName: id },
      contentBlocks: [text('Incoming event.')],
    });
    const initial = assistant('initial', [tool('read'), text('The first result.')]);
    const notice: AgentMessage = { ...assistant('notice', []), role: 'system' };
    const checking = assistant('checking', [text('Checking the build.')]);
    const final = assistant('final', [text('Everything is ready.')]);
    const firstWake = wake('build');
    const emptyWake = wake('empty');
    const lastWake = wake('review');
    const response = getResponseActivity([
      initial,
      notice,
      firstWake,
      checking,
      emptyWake,
      lastWake,
      final,
    ]);

    expect(response.segments.map(({ wakeMessage }) => wakeMessage?.id)).toEqual([
      undefined,
      'build',
      'empty',
      'review',
    ]);
    expect(response.segments.map(({ messages }) => messages.map(({ id }) => id))).toEqual([
      ['initial', 'notice'],
      ['checking'],
      [],
      ['final'],
    ]);
    expect(response.segments[0].messages[0]).toBe(initial);
    expect(response.segments[1].wakeMessage).toBe(firstWake);
    expect(response.segments.map(({ activityBlocks }) => activityBlocks)).toEqual([
      initial.contentBlocks,
      checking.contentBlocks,
      [],
      [],
    ]);
    expect(response.answerMessageId).toBe('final');
    expect([...response.visibleMessageIds]).toEqual([
      'notice',
      'build',
      'empty',
      'review',
      'final',
    ]);
  });

  it('keeps wake headers visible while folding older replies into shared activity', () => {
    const first = assistant('first', [
      text('Initial work.'),
      tool('first-tool'),
      text('First result.'),
    ]);
    const wake: AgentMessage = {
      id: 'wake',
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'pr_monitor_wake', repo: 'intent-hq/intent', prNumber: 42 },
      contentBlocks: [text('The review changed.')],
    };
    const earlier = assistant('earlier', [text('Checking the new review.')]);
    const second = assistant('second', [text('Review result.')]);
    const nextWake: AgentMessage = {
      ...wake,
      id: 'next-wake',
      metadata: { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
    };
    const tools = assistant('tools', [tool('latest-tool')], true);
    const response = getResponseActivity([first, wake, earlier, second, nextWake, tools], {
      isStreaming: true,
    });

    expect(response.answerMessageId).toBe('second');
    expect(response.latestToolMessageId).toBe('tools');
    expect([...response.visibleMessageIds]).toEqual(['wake', 'second', 'next-wake', 'tools']);
    expect(
      response.activityBlocks.filter((block) => block.type === 'text').map((block) => block.text),
    ).toEqual(['Initial work.', 'First result.', 'Checking the new review.']);

    const newer = assistant('newer', [text('New review result.')]);
    const updated = getResponseActivity([first, wake, earlier, second, newer, nextWake]);
    expect(updated.answerMessageId).toBe('newer');
    expect([...updated.visibleMessageIds]).toEqual(['wake', 'newer', 'next-wake']);
  });

  it('previews only the latest tool after written output while the response is live', () => {
    const written = assistant('written', [text('Checking the implementation.')]);
    const older = tool('older');
    const latest = tool('latest');
    const tools = assistant('tools', [
      older,
      { type: 'tool_result', tool_use_id: 'older', output: 'Earlier result' },
      latest,
      { type: 'tool_result', tool_use_id: 'latest', output: 'Latest result' },
    ]);
    const blank = assistant('blank', [text('  ')], true);
    const response = getResponseActivity([written, tools, blank], { isStreaming: true });

    expect(response.answerMessageId).toBe('written');
    expect(response.latestToolMessageId).toBe('tools');
    expect([...response.visibleMessageIds]).toEqual(['written', 'tools']);
    expect(response.activityBlocks).toContain(older);
    expect(response.activityBlocks).not.toContain(latest);
    const blocks = groupMessageBlocks(tools.contentBlocks!, false, false);
    expect([...getResponseVisibleLeaves(blocks, false, true)]).toEqual([latest]);

    const folded = getResponseActivity([written, tools, blank], {
      isStreaming: true,
      foldProgressText: true,
      previewLatestTool: false,
    });
    expect(folded.answerMessageId).toBeNull();
    expect([...folded.visibleMessageIds]).toEqual([]);
    expect(folded.activityBlocks).toContain(written.contentBlocks![0]);
    expect(folded.activityBlocks).toContain(latest);
    expect(folded.segments[0].messages).toEqual([written, tools, blank]);
    expect(folded.segments[0].messages[0]).toBe(written);
    expect([
      ...getResponseVisibleLeaves(
        groupMessageBlocks(written.contentBlocks!, false, false),
        written.id === folded.answerMessageId,
      ),
    ]).toEqual([]);
    const settled = getResponseActivity([written, tools, blank], { foldProgressText: true });
    expect(settled.answerMessageId).toBe('written');
    expect([...settled.visibleMessageIds]).toEqual(['written']);
    expect(settled.activityBlocks).not.toContain(written.contentBlocks![0]);

    const completed = getResponseActivity([written, tools, blank]);
    expect(completed.latestToolMessageId).toBeNull();
    expect([...completed.visibleMessageIds]).toEqual(['written']);
    expect(completed.activityBlocks).toContain(latest);
    const newer = getResponseActivity(
      [written, tools, assistant('newer', [text('The check passed.')])],
      { isStreaming: true },
    );
    expect(newer.latestToolMessageId).toBeNull();
    expect([...newer.visibleMessageIds]).toEqual(['newer']);
    expect(
      getResponseActivity([written, tools, assistant('action', [{ type: 'proposal' }])], {
        isStreaming: true,
      }).latestToolMessageId,
    ).toBeNull();
  });

  it('preserves original grouped tool identity in a live tool-only response', () => {
    const latest = tool('latest');
    const message = assistant('tools', [
      text('<group:Inspecting>'),
      tool('older'),
      latest,
      text('</group>'),
    ]);
    const response = getResponseActivity([message], { isStreaming: true });
    expect(response.answerMessageId).toBeNull();
    expect(response.latestToolMessageId).toBe('tools');
    expect([...response.visibleMessageIds]).toEqual(['tools']);
    const visible = getResponseVisibleLeaves(
      groupMessageBlocks(message.contentBlocks!, true, false),
      false,
      true,
    );
    expect([...visible]).toEqual([latest]);
    expect([...visible][0]).toBe(latest);
  });

  it('selects the latest useful answer without losing earlier narration from activity', () => {
    const first = assistant('first', [text('Looking.'), tool('a'), text('First answer.')]);
    const second = assistant('second', [text('Checking.'), tool('b'), text('Final answer.')]);
    const wake = {
      ...assistant('wake', [text('[WORKSPACE EVENTS] done')]),
      role: 'user',
      metadata: { type: 'event_notification' },
    } as AgentMessage;
    const response = getResponseActivity([first, wake, second]);
    expect(response.answerMessageId).toBe('second');
    expect(
      response.activityBlocks.filter(({ type }) => type === 'tool_use').map(({ id }) => id),
    ).toEqual(['a', 'b']);
    expect(
      response.activityBlocks.filter(({ type }) => type === 'text').map(({ text }) => text),
    ).toEqual(['Looking.', 'First answer.', 'Checking.']);
  });

  it('keeps the last written response through tool-only and empty continuations', () => {
    const messages = [
      assistant('answer', [text('Done.')]),
      assistant('tools', [tool('next')], true),
      assistant('blank', [text('  ')]),
    ];
    const response = getResponseActivity(messages);
    expect(response.answerMessageId).toBe('answer');
    expect([...response.visibleMessageIds]).toEqual(['answer']);
    expect(response.activityBlocks.some(({ text }) => text === 'Done.')).toBe(false);
    expect(getResponseActivity([messages[0], messages[2]]).answerMessageId).toBe('answer');
    expect(getResponseActivity([assistant('only-tools', [tool('a')])]).answerMessageId).toBeNull();
    expect(getResponseActivity([])).toEqual({
      answerMessageId: null,
      latestToolMessageId: null,
      activityBlocks: [],
      segments: [{ wakeMessage: null, messages: [], activityBlocks: [] }],
      wakeReplyPreviews: new Map(),
      visibleMessageIds: new Set(),
    });
  });

  it('does not preview an earlier tool after an unanswered wake', () => {
    const earlier = assistant('earlier', [text('The result is ready.'), tool('old-tool')]);
    const wake = {
      id: 'wake',
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
      contentBlocks: [text('Build completed.')],
    } as AgentMessage;
    const response = getResponseActivity([earlier, wake, assistant('blank', [], true)], {
      isStreaming: true,
    });
    expect(response.latestToolMessageId).toBeNull();
    expect([...response.visibleMessageIds]).toEqual(['earlier', 'wake']);
    expect(response.activityBlocks).toEqual([earlier.contentBlocks![1]]);
  });

  it('pairs a folded reply preview with its wake without repeating the visible answer', () => {
    const wake = (id: string): AgentMessage => ({
      id,
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: id, hookName: id },
      contentBlocks: [text('Incoming event.')],
    });
    const response = getResponseActivity([
      assistant('initial', [text('Initial answer.')]),
      wake('build'),
      assistant('checking', [text('Checking the build.'), tool('check')]),
      assistant('build-reply', [text('<group:Answer>**Build passed.** Review is next.</group>')]),
      assistant('housekeeping', [tool('cleanup')]),
      wake('unanswered'),
      wake('review'),
      assistant('review-reply', [text('Everything is ready.')]),
    ]);

    expect([...response.wakeReplyPreviews]).toEqual([
      ['build', '**Build passed.** Review is next.'],
    ]);
    expect(response.answerMessageId).toBe('review-reply');
    expect([...response.visibleMessageIds]).toEqual([
      'build',
      'unanswered',
      'review',
      'review-reply',
    ]);
  });

  it('does not expose reasoning, code or tool output as a wake reply preview', () => {
    const wake: AgentMessage = {
      id: 'wake',
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
      contentBlocks: [text('Build finished.')],
    };
    const response = getResponseActivity([
      wake,
      assistant('internal', [
        { type: 'thinking', text: 'Private reasoning.' },
        text('<group:Prepping>Reasoning phase.</group>'),
        tool('check'),
        { type: 'tool_result', tool_use_id: 'check', output: 'Tool output.' },
        { type: 'code', text: 'const implementation = true;' },
      ]),
      { ...wake, id: 'next-wake' },
      assistant('answer', [text('The final answer.')]),
    ]);
    expect(response.wakeReplyPreviews.size).toBe(0);
  });

  it('keeps reply preview ownership bounded by each original wake', () => {
    const wake: AgentMessage = {
      id: 'first-wake',
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
      contentBlocks: [text('Build finished.')],
    };
    const response = getResponseActivity([
      assistant('before-wake', [text('Earlier work.')]),
      wake,
      assistant('first-update', [text('Checking the build.')]),
      assistant('first-result', [text('The build passed.')]),
      { ...wake, id: 'second-wake' },
      assistant('only-tools', [tool('follow-up')]),
      assistant('next-update', [text('Checking the review.')]),
      assistant('answer', [text('Everything is ready.')]),
    ]);
    expect(response.segments.map(({ messages }) => messages.map(({ id }) => id))).toEqual([
      ['before-wake'],
      ['first-update', 'first-result'],
      ['only-tools', 'next-update', 'answer'],
    ]);
    expect([...response.wakeReplyPreviews]).toEqual([
      ['first-wake', 'The build passed.'],
      ['second-wake', 'Checking the review.'],
    ]);
    expect(response.answerMessageId).toBe('answer');
  });

  it('selects a useful answer after a tool in another source and retains earlier rich output', () => {
    const messages = [
      assistant('old', [
        text('Earlier answer.'),
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      ]),
      assistant('tools', [tool('next')]),
      assistant('final', [text('New answer.')]),
    ];
    const working = getResponseActivity(messages.slice(0, 2));
    expect(working.answerMessageId).toBe('old');
    expect([...working.visibleMessageIds]).toEqual(['old']);
    const response = getResponseActivity(messages);
    expect(response.answerMessageId).toBe('final');
    expect([...response.visibleMessageIds]).toEqual(['old', 'final']);
    expect(
      response.activityBlocks.filter(({ type }) => type === 'text').map(({ text }) => text),
    ).toEqual(['Earlier answer.']);
  });

  it('replaces the visible response when newer narration precedes more tool activity', () => {
    const previous = assistant('previous', [text('The initial check passed.')]);
    const current = assistant(
      'current',
      [text('Checking the remaining case.'), tool('next')],
      true,
    );
    const response = getResponseActivity([previous, current]);
    expect(response.answerMessageId).toBe('current');
    expect([...response.visibleMessageIds]).toEqual(['current']);
    expect(response.activityBlocks).toEqual([
      previous.contentBlocks![0],
      current.contentBlocks![1],
    ]);
    expect([
      ...getResponseVisibleLeaves(groupMessageBlocks(current.contentBlocks!, true, false), true),
    ]).toEqual([current.contentBlocks![0]]);
  });

  it('keeps finishing text visible when compaction follows in the same message', () => {
    const content = [
      tool('work'),
      text('Verified with repeated live scrolling and 18 browser cases.'),
      text('The updated preview is open.'),
      { ...tool('compact'), name: 'compact' },
    ];
    const message = assistant('finished', content);
    const response = getResponseActivity([message]);
    expect(response.answerMessageId).toBe('finished');
    expect(response.activityBlocks).toEqual([content[0], content[3]]);
    expect([...getResponseVisibleLeaves(groupMessageBlocks(content, false, false), true)]).toEqual([
      content[1],
      content[2],
    ]);
  });

  it('keeps prior rich/actions and only selected answer leaves visible without changing raw paths', () => {
    const content = [
      text('Working.'),
      tool('a'),
      text('Done.'),
      { type: 'image', data: 'AAAA', mimeType: 'image/png' },
      { type: 'proposal' },
    ] as ContentBlock[];
    const blocks = groupMessageBlocks(content, false, false);
    const answerVisible = getResponseVisibleLeaves(blocks, true);
    expect([...answerVisible]).toEqual([content[2], content[3], content[4]]);
    expect([...getResponseVisibleLeaves(blocks, false)]).toEqual([content[3], content[4]]);
    expect(blocks).toEqual(content);
    const message = assistant('mixed', content);
    const response = getResponseActivity([message], {
      isStreaming: true,
      foldProgressText: true,
      previewLatestTool: false,
    });
    expect(response.answerMessageId).toBeNull();
    expect([...response.visibleMessageIds]).toEqual(['mixed']);
    expect([...getResponseVisibleLeaves(blocks, message.id === response.answerMessageId)]).toEqual([
      content[3],
      content[4],
    ]);
    expect(response.activityBlocks).toEqual(content.slice(0, 3));
    expect(message.contentBlocks).toBe(content);
  });

  it('retains useful prose before a later action-only message and preserves action visibility', () => {
    const messages = [
      assistant('answer', [text('Choose a workspace.')]),
      assistant('action', [{ type: 'proposal' }]),
    ];
    expect(getResponseActivity(messages).answerMessageId).toBe('answer');
    expect(getResponseActivity(messages).activityBlocks).toEqual([]);
  });

  it('uses the same normalized authored-group and reasoning leaves as the raw renderer', () => {
    const message = assistant('answer', [
      text('<group:Working>Inspecting.'),
      tool('a'),
      text('Done.</group>'),
    ]);
    const raw = groupMessageBlocks(message.contentBlocks!, false, false);
    const visible = getResponseVisibleLeaves(raw, true);
    expect([...visible].map(({ text }) => text)).toEqual(['Done.']);
    const response = getResponseActivity([message]);
    expect(response.answerMessageId).toBe('answer');
    expect(response.activityBlocks.some(({ text }) => text === 'Inspecting.')).toBe(true);
    expect(response.activityBlocks.some(({ text }) => text === 'Done.')).toBe(false);
  });

  it('exposes only useful answer, persistent output, and notice-bearing source wrappers', () => {
    const messages = [
      assistant('old-prose', [text('Old update.')]),
      assistant('rich', [{ type: 'proposal' }]),
      { ...assistant('error', []), error: 'Could not finish.' },
      { ...assistant('interrupted', []), metadata: { interrupted: true, stopReason: 'cancelled' } },
      { ...assistant('refusal', []), metadata: { finishReason: 'refusal' } },
      { ...assistant('limit', []), metadata: { finishReason: 'max_tokens' } },
      { ...assistant('request-limit', []), metadata: { finishReason: 'max_turn_requests' } },
      assistant('tools', [tool('call')]),
      assistant('answer', [text('Final answer.')]),
    ];
    const response = getResponseActivity(messages);
    expect([...response.visibleMessageIds]).toEqual([
      'rich',
      'error',
      'interrupted',
      'refusal',
      'limit',
      'request-limit',
      'answer',
    ]);
    expect(response.answerMessageId).toBe('answer');
    const interruptedProse = text('I will build the PR.');
    const interruptedImage: ContentBlock = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const interrupted = {
      ...assistant('partial', [interruptedProse, interruptedImage]),
      metadata: {
        interrupted: true,
        stopReason: 'interrupted',
        interruptReason: 'preempted_by_message',
        interruptedBy: { kind: 'agent' as const, name: 'Coordinator' },
      },
    };
    const interruptedSources = [...messages.slice(0, -1), interrupted];
    const stopped = getResponseActivity(interruptedSources, { foldProgressText: true });
    expect(stopped.answerMessageId).toBeNull();
    expect([...stopped.visibleMessageIds]).toEqual([
      'rich',
      'error',
      'interrupted',
      'refusal',
      'limit',
      'request-limit',
      'partial',
    ]);
    expect(stopped.activityBlocks).toContain(interruptedProse);
    expect(stopped.activityBlocks).not.toContain(interruptedImage);
    expect([
      ...getResponseVisibleLeaves(
        groupMessageBlocks(interrupted.contentBlocks!, false, false),
        false,
      ),
    ]).toEqual([interruptedImage]);
    expect(stopped.segments[0].messages.at(-1)).toBe(interrupted);
    const recovered = getResponseActivity([...interruptedSources, messages.at(-1)!], {
      foldProgressText: true,
    });
    expect(recovered.answerMessageId).toBe('answer');
    expect(recovered.visibleMessageIds.has('answer')).toBe(true);
    expect(recovered.visibleMessageIds.has('partial')).toBe(true);
  });

  it('preserves authored group labels in activity summary leaves', () => {
    const response = getResponseActivity([
      assistant('group', [text('<group:Inspecting>Reading.'), tool('a'), text('</group>Done.')]),
    ]);
    expect(response.activityBlocks[0]).toMatchObject({
      type: 'text',
      text: '**Inspecting**',
      metadata: { turnActivityHeading: true },
    });
  });

  it('selects provider reasoning-as-text replies and wake previews without exposing default reasoning', () => {
    const initial = assistant('initial', [text('Earlier answer.')]);
    const wake: AgentMessage = {
      id: 'wake',
      role: 'user',
      timestamp: '2026-10-22T00:01:00Z',
      metadata: { type: 'hook_wake', hookId: 'build', hookName: 'Build' },
      contentBlocks: [text('Build finished.')],
    };
    const update = assistant('update', [
      tool('check'),
      { type: 'thinking', content: 'The build passed.\n<!-- suggested-prompts\nShip it.\n-->' },
    ]);
    const final = assistant('final', [{ type: 'thinking', text: 'Everything is ready.' }]);
    const messages = [initial, wake, update, final];
    const response = getResponseActivity(messages, { reasoningAsText: true });

    expect(response.answerMessageId).toBe('final');
    expect([...response.visibleMessageIds]).toEqual(['wake', 'final']);
    expect([...response.wakeReplyPreviews]).toEqual([['wake', 'The build passed.']]);
    expect(response.activityBlocks).toContain(initial.contentBlocks![0]);
    expect(response.activityBlocks).toContain(update.contentBlocks![0]);
    expect(response.activityBlocks.some((block) => block.text === 'Everything is ready.')).toBe(
      false,
    );
    expect(response.segments[1].messages).toEqual([update, final]);
    expect(response.segments[1].messages[1]).toBe(final);
    expect(final.contentBlocks![0]).toEqual({ type: 'thinking', text: 'Everything is ready.' });
    expect(update.contentBlocks![1].type).toBe('thinking');

    const original = getResponseActivity(messages);
    expect(original.answerMessageId).toBe('initial');
    expect([...original.visibleMessageIds]).toEqual(['initial', 'wake']);
    expect(original.wakeReplyPreviews.size).toBe(0);
    expect(original.activityBlocks).toContain(final.contentBlocks![0]);
  });

  it('does not select reasoning-phase descriptions or suggested-prompt-only continuations', () => {
    const messages = [
      assistant('answer', [text('Done.')]),
      assistant('reasoning', [text('<group:Prepping>Internal detail</group>')]),
      assistant('prompts', [text('<!-- suggested-prompts\nContinue\n-->')]),
    ];
    expect(getResponseActivity(messages).answerMessageId).toBe('answer');
  });

  it('keeps intermediate replies folded when truncatedAtEnd marks newer reply rows pruned', () => {
    const messages = [
      assistant('step-1', [text('First check complete.')]),
      assistant('step-2', [text('Second check complete.')]),
    ];
    const truncated = getResponseActivity(messages, {
      foldProgressText: true,
      truncatedAtEnd: true,
    });
    expect(truncated.answerMessageId).toBeNull();
    expect([...truncated.visibleMessageIds]).toEqual([]);
    expect(truncated.activityBlocks).toEqual([
      messages[0].contentBlocks![0],
      messages[1].contentBlocks![0],
    ]);

    const attached = getResponseActivity(messages, { foldProgressText: true });
    expect(attached.answerMessageId).toBe('step-2');
    expect([...attached.visibleMessageIds]).toEqual(['step-2']);
  });

  it('does not treat unloaded bodyOmitted stubs as standalone persistent output', () => {
    const workOnly = assistant('work-omitted', [
      { type: 'tool_use', id: 'work-omitted:0', bodyOmitted: true },
      { type: 'tool_result', id: 'work-omitted:1', bodyOmitted: true },
      { type: 'image', id: 'work-omitted:2', bodyOmitted: true },
    ]);
    const final = assistant('final', [text('Final answer.')]);
    const response = getResponseActivity([workOnly, final]);
    expect(response.answerMessageId).toBe('final');
    expect([...response.visibleMessageIds]).toEqual(['final']);
  });
});
