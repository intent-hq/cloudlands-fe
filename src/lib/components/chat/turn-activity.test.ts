import { describe, expect, it } from 'vitest';
import type { ContentBlock } from '$shared/types';
import type { ContentBlockGroup } from '$lib/utils/messageParser';
import { groupMessageBlocks } from './operational-run-collapse';

const text = (text: string): ContentBlock => ({ type: 'text', text });
const tool = (id: string): ContentBlock => ({ type: 'tool_use', id, name: 'view' });

describe('condensed turn activity', () => {
  it('wraps all intermediate text, tools and thinking into exactly one group', () => {
    const thinking: ContentBlock = { type: 'thinking', text: 'Reasoning.' };
    const blocks = [
      text('Reading.'),
      tool('a'),
      text('Checking.'),
      thinking,
      tool('b'),
      text('Done.'),
    ];
    const grouped = groupMessageBlocks(blocks, false, true);
    expect(grouped).toHaveLength(2);
    const activity = grouped[0] as ContentBlockGroup;
    expect(activity.type).toBe('content_group');
    expect(activity.collapsedRun).toEqual({ tools: 2, thinking: 1 });
    expect(activity.turnActivity).toBe(true);
    expect(activity.children).toEqual(blocks.slice(0, -1));
    expect(grouped[1]).toBe(blocks.at(-1));
  });

  it('preserves authored labels and source leaves on expansion', () => {
    const blocks = [text('<group:Working>Reading.'), tool('a'), text('</group>Done.')];
    const full = groupMessageBlocks(blocks, false, false);
    const condensed = groupMessageBlocks(blocks, false, true);
    const children = (condensed[0] as ContentBlockGroup).children;
    expect(children[0].text).toContain('Working');
    expect(children.slice(1)).toEqual((full[0] as ContentBlockGroup).children);
    expect(condensed[1]).toEqual(full[1]);
  });

  it('creates activity for a single tool and streams it until the turn ends', () => {
    const blocks = [tool('a')];
    const [activity] = groupMessageBlocks(blocks, true, true) as ContentBlockGroup[];
    expect(activity.children).toEqual(blocks);
    expect(activity.isStreaming).toBe(true);
    expect(activity.turnActivity).toBe(true);
  });

  it.each(['</group>', ''])(
    'exposes the answer after the final tool inside a group ending %j',
    (close) => {
      const blocks = [text('<group:Working>Reading.'), tool('a'), text(`Done.${close}`)];
      const grouped = groupMessageBlocks(blocks, false, true);
      expect(grouped).toHaveLength(2);
      expect(grouped[1]).toMatchObject({ type: 'text', text: 'Done.' });
      expect((grouped[0] as ContentBlockGroup).children.map((child) => child.text)).not.toContain(
        'Done.',
      );
    },
  );

  it('does not wrap answer-only or empty turns', () => {
    const answer = [text('Hello.')];
    expect(groupMessageBlocks(answer, false, true)).toEqual(answer);
    expect(groupMessageBlocks([], false, true)).toEqual([]);
  });

  it('retains the full interleaved transcript when disabled', () => {
    const blocks = [text('Reading.'), tool('a'), text('Done.')];
    expect(groupMessageBlocks(blocks, false, false)).toEqual(blocks);
  });
});
