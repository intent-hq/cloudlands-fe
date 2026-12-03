/** @vitest-environment jsdom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  projectStandaloneReasoningTitles,
  extractStandaloneReasoningTitles,
} from '../reasoning-heading';

describe('reasoning row projection', () => {
  it('projects one source fragment per emitted title without creating DOM', () => {
    const create = vi.spyOn(document, 'createElement');
    const source = '## A &amp; `B`\n\n**C \\* D**\n\nLast\n---';
    const fragments = projectStandaloneReasoningTitles(source);
    expect(fragments).toHaveLength(3);
    expect(create).not.toHaveBeenCalled();
    create.mockRestore();
    expect(fragments?.flatMap((fragment) => extractStandaloneReasoningTitles(fragment)!)).toEqual(
      extractStandaloneReasoningTitles(source),
    );
  });
  it('keeps body disclosures whole and rejects indented code as titles', () => {
    expect(projectStandaloneReasoningTitles('## A\n\nBody.')).toBeNull();
    expect(projectStandaloneReasoningTitles('    ## code')).toBeNull();
  });
});

import { createWindowItemProjector, projectGroupHeaders } from '../operational-window-items';
let projectWindowItems: ReturnType<typeof createWindowItemProjector>;
beforeEach(() => {
  projectWindowItems = createWindowItemProjector();
});
import { groupContentBlocks, type ContentBlockGroup } from '$lib/utils/messageParser';
import type { ContentBlock } from '$shared/types';

describe('canonical renderer rows', () => {
  it('changes headerless wrapper kind without changing canonical identity or source paths', () => {
    const group: ContentBlockGroup = {
      type: 'content_group',
      name: 'Work',
      isStreaming: false,
      children: [{ type: 'tool_use', id: 'inspect', name: 'inspect', input: {} }],
    };
    const raw = projectWindowItems([group], 'message', () => true);
    const collapsed = projectGroupHeaders(raw, false);
    expect(raw[0].kind).toBe('group');
    expect(collapsed[0]).toEqual({ ...raw[0], kind: 'content' });
    expect(collapsed[0].block).toBe(group);
    expect(projectGroupHeaders(raw, true)).toBe(raw);
    const reopened = projectWindowItems([group], 'message', () => true);
    expect(reopened[0].key).toBe(collapsed[0].key);
    expect(reopened[0].navigation).toEqual(collapsed[0].navigation);
    expect(reopened[0].kind).toBe('group');
  });

  it('continues an unanchored streaming tag after a closed same-name group is prepended', () => {
    const initial = projectWindowItems(
      groupContentBlocks([{ type: 'text', text: '<group:Work>' }], true),
      'message',
      () => true,
    );
    const updated = projectWindowItems(
      groupContentBlocks(
        [
          { type: 'text', text: '<group:Work>Earlier unrelated description</group>' },
          { type: 'text', text: '<group:Work>' },
          { type: 'tool_use', id: 'a', name: 'inspect', input: {} },
        ],
        true,
      ),
      'message',
      () => true,
    );
    expect(updated[1].key).toBe(initial[0].key);
    expect(updated[0].key).not.toBe(initial[0].key);
  });

  it('reserves a surviving source anchor before a new same-name group can claim it', () => {
    const original: ContentBlock[] = [
      { type: 'text', text: '<group:Work>' },
      { type: 'tool_use', id: 'a', name: 'inspect', input: {} },
    ];
    const initial = projectWindowItems(groupContentBlocks(original, true), 'message', () => true);
    const updated = projectWindowItems(
      groupContentBlocks(
        [{ type: 'text', text: '<group:Work>Earlier unrelated description</group>' }, ...original],
        true,
      ),
      'message',
      () => true,
    );
    expect(updated[1].key).toBe(initial[0].key);
    expect(updated[0].key).not.toBe(initial[0].key);
  });

  it('preserves group identity through prose insertion and child regrouping, but not replacement', () => {
    const a: ContentBlockGroup = {
      type: 'content_group',
      name: 'A',
      isStreaming: false,
      children: [{ type: 'tool_use', id: 'a', name: 'inspect', input: {} }],
    };
    const b: ContentBlockGroup = {
      type: 'content_group',
      name: 'B',
      isStreaming: false,
      children: [{ type: 'tool_use', id: 'b', name: 'inspect', input: {} }],
    };
    const initial = projectWindowItems([a, b], 'message', () => true);
    const state = new Map(initial.map((item, index) => [item.key, { expanded: index === 0 }]));
    const inserted = projectWindowItems(
      [{ type: 'text', text: 'Intro' }, { ...a }, { ...b }],
      'message',
      () => true,
    );
    expect(inserted.slice(1).map((x) => x.key)).toEqual(initial.map((x) => x.key));
    expect(state.get(inserted[1].key)?.expanded).toBe(true);
    const regrouped = projectWindowItems(
      [{ ...a, children: [...a.children, ...b.children] }],
      'message',
      () => true,
    );
    expect(regrouped[0].key).toBe(initial[0].key);
    const replacement = projectWindowItems(
      [{ ...a, children: [{ type: 'tool_use', id: 'new', name: 'inspect', input: {} }] }],
      'message',
      () => true,
    );
    expect(replacement[0].key).not.toBe(initial[0].key);
    expect(state.has(replacement[0].key)).toBe(false);
  });

  it('keeps tools stable through updates and regrouping without heading DOM', () => {
    const create = vi.spyOn(document, 'createElement');
    const tool = { type: 'tool_use' as const, id: 'tool-1', name: 'inspect', input: {} };
    const group: ContentBlockGroup = {
      type: 'content_group',
      name: 'Work',
      children: [tool],
      isStreaming: false,
    };
    const standalone = projectWindowItems([tool], 'message', () => true);
    const grouped = projectWindowItems([tool], 'message', () => true, group, 1);
    expect(grouped[0].key).toBe(standalone[0].key);
    expect(grouped[0].mountPath).not.toBe(standalone[0].mountPath);
    expect(projectWindowItems([{ ...tool, name: 'updated' }], 'message', () => true)[0].key).toBe(
      standalone[0].key,
    );
    expect(create).not.toHaveBeenCalled();
    create.mockRestore();
  });

  it('keeps a tag-first group header stable as its name and children arrive', () => {
    const empty: ContentBlockGroup = {
      type: 'content_group',
      name: '',
      isStreaming: true,
      children: [],
    };
    const filled: ContentBlockGroup = {
      ...empty,
      name: 'Review',
      children: [{ type: 'text', id: 'description', text: 'Description' }],
    };
    expect(projectWindowItems([empty], 'message', () => true)[0].key).toBe(
      projectWindowItems([filled], 'message', () => true)[0].key,
    );
  });

  it('distinguishes idless groups and children and repeated provider identities', () => {
    const groups: ContentBlockGroup[] = ['First', 'Second'].map((name) => ({
      type: 'content_group',
      name,
      isStreaming: false,
      children: [
        { type: 'text', text: 'Description' },
        { type: 'thinking', text: '## Thought' },
      ],
    }));
    const parents = projectWindowItems(groups, 'message', () => true);
    expect(new Set(parents.map((x) => x.key)).size).toBe(2);
    const children = groups.flatMap((group, index) =>
      projectWindowItems(group.children, 'message', () => true, group, index),
    );
    expect(new Set(children.map((x) => x.key)).size).toBe(4);
    expect(new Set([...parents, ...children].map((x) => x.key)).size).toBe(6);
    const repeated = projectWindowItems(
      [
        { type: 'thinking', id: 'same', text: '## One' },
        { type: 'thinking', id: 'same', text: '## Two' },
      ],
      'message',
      () => true,
    );
    expect(new Set(repeated.map((x) => x.key)).size).toBe(2);
  });
});
