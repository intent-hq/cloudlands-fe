import { describe, expect, it } from 'vitest';
import type { ContentBlock } from '$shared/types';
import type { ContentBlockGroup, RenderContentBlock } from '$lib/utils/messageParser';
import {
  deriveTurnFold,
  searchDisclosureStateKey,
  TURN_FOLD_DISCLOSURE_ID,
  turnFoldStateKey,
  type TurnFoldInput,
} from './turn-fold';

const tool = (id: string): ContentBlock =>
  ({ type: 'tool_use', id, name: 'view', input: {} }) as ContentBlock;
const result = (id: string): ContentBlock =>
  ({ type: 'tool_result', tool_use_id: id, output: 'ok' }) as ContentBlock;
const thinking = (id: string): ContentBlock => ({ type: 'thinking', id, text: 'Plan' });
const text = (value: string): ContentBlock => ({ type: 'text', text: value });
const image = (): ContentBlock =>
  ({ type: 'image', data: 'abc', mimeType: 'image/png' }) as ContentBlock;
const proposal = (): ContentBlock =>
  ({
    type: 'proposal',
    proposal: {
      kind: 'settings-change',
      payload: { key: 'k', value: 'v' },
      preview: { title: 'Update Setting' },
      applyToolCallId: 'apply-1',
    },
  }) as unknown as ContentBlock;
const group = (children: ContentBlock[]): ContentBlockGroup => ({
  type: 'content_group',
  name: 'Working',
  isStreaming: false,
  children,
});

const timing = {
  turnStartedAt: '2026-12-02T10:00:00Z',
  turnEndedAt: '2026-12-02T10:03:12.500Z',
};
const done: TurnFoldInput = { enabled: true, isStreaming: false, metadata: timing };

function hiddenOf(blocks: RenderContentBlock[], input = done) {
  const fold = deriveTurnFold(blocks, input);
  return fold ? [...fold.hidden].sort((a, b) => a - b) : null;
}

describe('deriveTurnFold', () => {
  it('folds every block before the final reply', () => {
    const blocks = [
      text('Let me look.'),
      tool('a'),
      result('a'),
      thinking('t'),
      group([tool('b'), result('b')]),
      text('Found it.'),
      tool('c'),
      result('c'),
      text('Here is the answer.'),
      image(),
    ];
    expect(hiddenOf(blocks)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('measures the duration from the daemon turn window', () => {
    const fold = deriveTurnFold([tool('a'), text('Done.')], done);
    expect(fold?.durationMs).toBe(192_500);
  });

  it('stays off when the setting is off, while streaming, or for a stopped turn', () => {
    const blocks = [tool('a'), text('Done.')];
    expect(hiddenOf(blocks, { ...done, enabled: false })).toBeNull();
    expect(hiddenOf(blocks, { ...done, isStreaming: true })).toBeNull();
    expect(hiddenOf(blocks, { ...done, metadata: { ...timing, interrupted: true } })).toBeNull();
  });

  it('does not fold a turn that ends on work instead of a reply', () => {
    expect(hiddenOf([text('Checking.'), tool('a'), result('a')])).toBeNull();
    expect(hiddenOf([text('Done.'), group([tool('a')])])).toBeNull();
  });

  it('does not fold a turn that is only a reply', () => {
    expect(hiddenOf([text('Hello.'), image()])).toBeNull();
  });

  it('looks through paired tool results and blank text at the end', () => {
    expect(hiddenOf([tool('a'), text('Done.'), result('a'), text('  ')])).toEqual([0]);
  });

  it('treats a standalone tool result as work', () => {
    expect(hiddenOf([text('Done.'), result('orphan')])).toBeNull();
  });

  it('keeps a proposal visible inside the folded work', () => {
    expect(hiddenOf([tool('a'), proposal(), tool('b'), text('Approve the change.')])).toEqual([
      0, 2,
    ]);
  });

  it('folds without a duration when the row has no turn window', () => {
    const fold = deriveTurnFold([tool('a'), text('Done.')], { ...done, metadata: undefined });
    expect(fold?.hidden.size).toBe(1);
    expect(fold?.durationMs).toBeUndefined();
  });

  it('shows no duration for a partial, malformed or reversed window', () => {
    const durationOf = (metadata: TurnFoldInput['metadata']) =>
      deriveTurnFold([tool('a'), text('Done.')], { ...done, metadata })?.durationMs;
    expect(durationOf({ turnStartedAt: timing.turnStartedAt })).toBeUndefined();
    expect(durationOf({ turnStartedAt: 'soon', turnEndedAt: timing.turnEndedAt })).toBeUndefined();
    expect(
      durationOf({ turnStartedAt: timing.turnEndedAt, turnEndedAt: timing.turnStartedAt }),
    ).toBeUndefined();
  });
});

describe('searchDisclosureStateKey', () => {
  const resolveTarget = (messageId: string, path: string) => `${messageId}/${path}`;

  it('keys an opened fold by the state its row retains, so search can close it unmounted', () => {
    expect(searchDisclosureStateKey('m1', TURN_FOLD_DISCLOSURE_ID, resolveTarget)).toBe(
      turnFoldStateKey('m1'),
    );
  });

  it('resolves group and reasoning disclosures to their windowed row', () => {
    expect(searchDisclosureStateKey('m1', 'group:b:3', resolveTarget)).toBe('m1/b:3');
    expect(searchDisclosureStateKey('m1', 'thinking:b:0:c:2', resolveTarget)).toBe('m1/b:0:c:2');
  });
});
