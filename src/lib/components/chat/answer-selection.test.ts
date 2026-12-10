import { describe, expect, it } from 'vitest';
import type { ContentBlock } from '$shared/types';
import type { ContentBlockGroup } from '$lib/utils/messageParser';
import { selectTurnAnswer } from './answer-selection';

const text = (text: string): ContentBlock => ({ type: 'text', text });
const tool = (id: string): ContentBlock => ({ type: 'tool_use', id, name: 'view' });
const thinking: ContentBlock = { type: 'thinking', text: 'Checking.' };
const group = (children: ContentBlock[]): ContentBlockGroup => ({
  type: 'content_group',
  name: 'Working',
  isStreaming: false,
  children,
});

describe('selectTurnAnswer', () => {
  it('keeps all parts of a text-only answer', () => {
    const blocks = [text('First part.'), text('Second part.')];
    expect(selectTurnAnswer(blocks)).toEqual({ activity: [], answer: blocks });
  });

  it('selects every answer part after the last tool call, not the last physical block', () => {
    const intro = text('Looking into it.');
    const first = text('The result is ready.');
    const last = text('Here is how to use it.');
    const call = tool('call');
    const result: ContentBlock = { type: 'tool_result', tool_use_id: 'call', output: 'ok' };
    const image: ContentBlock = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
    const blocks = [intro, call, first, thinking, image, last, result];
    const selected = selectTurnAnswer(blocks);
    expect(selected.answer).toEqual([first, image, last]);
    expect(selected.activity).toEqual([intro, call, thinking, result]);
    expect(selected.answer[0]).toBe(first);
    expect(blocks).toEqual([intro, call, first, thinking, image, last, result]);
  });

  it('keeps the latest written update visible while subsequent tools run', () => {
    const blocks = [text('I will read it.'), tool('a'), text('One more check.'), tool('b')];
    expect(selectTurnAnswer(blocks)).toEqual({
      activity: [blocks[0], blocks[1], blocks[3]],
      answer: [blocks[2]],
    });
  });

  it('retains a multipart finishing statement before compaction and a late result', () => {
    const first = text('Verified with repeated live scrolling and 18 browser cases.');
    const second = text('The updated preview is open.');
    const work = tool('work');
    const compact = { ...tool('compact'), name: 'compact' };
    const result: ContentBlock = { type: 'tool_result', tool_use_id: 'compact', output: 'Done' };
    expect(selectTurnAnswer([work, first, thinking, second, compact, result])).toEqual({
      activity: [work, thinking, compact, result],
      answer: [first, second],
    });
  });

  it('keeps rich output and action requests visible even before another tool call', () => {
    const proposal: ContentBlock = { type: 'proposal' };
    const image: ContentBlock = { type: 'image', data: 'AAAA' };
    const question = {
      type: 'resource',
      resource: { mimeType: 'application/vnd.intent.question+json', text: '{}' },
    } as unknown as ContentBlock;
    const call = tool('a');
    const answer = text('Choose an option.');
    expect(selectTurnAnswer([proposal, image, question, call, answer])).toEqual({
      activity: [call],
      answer: [proposal, image, question, answer],
    });
  });

  it('preserves standalone results while paired results stay with their tool', () => {
    const orphan: ContentBlock = { type: 'tool_result', tool_use_id: 'old', output: 'Warning' };
    const call = tool('a');
    const paired: ContentBlock = { type: 'tool_result', tool_use_id: 'a', output: 'ok' };
    expect(selectTurnAnswer([orphan, call, paired])).toEqual({
      activity: [call, paired],
      answer: [orphan],
    });
  });

  it('keeps normalized operational groups intact and selects prose after them', () => {
    const working = group([text('Inspecting.'), tool('nested')]);
    const answer = text('Done.');
    expect(selectTurnAnswer([working, answer])).toEqual({ activity: [working], answer: [answer] });
  });

  it('hoists actions from authored groups without losing their surrounding activity', () => {
    const proposal: ContentBlock = { type: 'proposal' };
    const call = tool('nested');
    const working = group([text('Inspecting.'), proposal, call]);
    const selected = selectTurnAnswer([working]);
    expect(selected.answer).toEqual([working.children[0], proposal]);
    expect((selected.activity[0] as ContentBlockGroup).children).toEqual([call]);
  });

  it('keeps a completed text answer followed by reasoning visible', () => {
    const answer = text('Answer: 42.');
    expect(selectTurnAnswer([thinking, answer, thinking])).toEqual({
      activity: [thinking, thinking],
      answer: [answer],
    });
  });

  it('does not lose grouped answers without operations', () => {
    const answer = group([text('First part.'), text('Second part.')]);
    expect(selectTurnAnswer([answer])).toEqual({ activity: [], answer: [answer] });
  });

  it.each([false, true])(
    'selects tail prose inside an authored group (streaming: %s)',
    (isStreaming) => {
      const intro = text('Inspecting.');
      const call = tool('nested');
      const first = text('Result one.');
      const second = text('Result two.');
      const working = { ...group([intro, call, first, thinking, second]), isStreaming };
      const selected = selectTurnAnswer([working]);
      expect(selected.answer).toEqual([first, second]);
      expect((selected.activity[0] as ContentBlockGroup).children).toEqual([intro, call, thinking]);
      expect(working.children).toEqual([intro, call, first, thinking, second]);
    },
  );

  it('uses the final tool leaf across groups and keeps reasoning-phase prose as activity', () => {
    const earlier = group([tool('first'), text('Intermediate.')]);
    const final = text('Done.');
    const later = group([tool('last'), final]);
    const reasoning = { ...group([text('Internal reasoning.')]), isReasoningPhase: true };
    const selected = selectTurnAnswer([earlier, later, reasoning]);
    expect(selected.answer).toEqual([final]);
    expect(selected.activity[0]).toBe(earlier);
    expect(selected.activity.at(-1)).toBe(reasoning);
  });

  it('handles empty and reasoning-only turns', () => {
    expect(selectTurnAnswer([])).toEqual({ activity: [], answer: [] });
    expect(selectTurnAnswer([thinking])).toEqual({ activity: [thinking], answer: [] });
  });
});
