/** @vitest-environment jsdom */
import { cleanup, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import OperationalPanelHost from './OperationalPanelHost.svelte';
import OperationalWindowReactivityHost from './OperationalWindowReactivityHost.svelte';
import type { AgentMessage } from '$shared/types';
import { groupContentBlocks } from '$lib/utils/messageParser';
import { normalizeResponseGroups } from '../response-group-blocks';
import { createWindowItemProjector } from '../operational-window-items';
import { findChatSearchMatches } from '../chat-search';
import type { provideOperationalPanel, WindowSegment } from '../operational-panel.svelte';

// eslint-disable-next-line themis/collection-state-shape -- Local test scheduler queues, not Redux state.
const phases = vi.hoisted(() => ({ reads: [] as (() => void)[], writes: [] as (() => void)[] }));
vi.mock('$lib/utils/layout-phases', () => ({
  scheduleLayoutRead: (callback: () => void) => {
    phases.reads.push(callback);
    return vi.fn();
  },
  scheduleLayoutWrite: (callback: () => void) => {
    phases.writes.push(callback);
    return vi.fn();
  },
}));

let panel: ReturnType<typeof provideOperationalPanel>;
const entry = { key: 'same-row', kind: 'tool' as const, estimatedHeight: 28 };
function node(top = 0) {
  const element = document.createElement('div');
  document.body.append(element);
  vi.spyOn(element, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: top,
    left: 0,
    top,
    right: 600,
    bottom: top + 28,
    width: 600,
    height: 28,
    toJSON: () => ({}),
  });
  return element;
}
function frame() {
  const reads = phases.reads.splice(0);
  reads.forEach((read) => read());
  phases.writes.splice(0).forEach((write) => write());
}
beforeEach(() => {
  phases.reads.length = phases.writes.length = 0;
  render(OperationalPanelHost, { ready: (owner) => (panel = owner) });
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, 'scrollingElement');
  document.documentElement.scrollTop = 0;
});

describe('panel scope work', () => {
  function addScopes(count: number) {
    return Array.from({ length: count }, (_, index) =>
      panel.attach(
        `message${index}`,
        node(),
        Array.from({ length: 4 }, (_, row) => ({
          key: `message${index}:row${row}`,
          kind: 'tool' as const,
          estimatedHeight: 28,
          navigation: { messageId: `message${index}`, path: `b:${row}` },
        })),
        vi.fn(),
      ),
    );
  }

  it('bounds full-panel descriptor work across a batch of new message scopes', () => {
    const rebuild = vi.spyOn(panel.policy, 'setEntries');
    const snapshots = vi.spyOn(panel.policy, 'snapshot');
    const scopeCount = 80;
    addScopes(scopeCount);
    // Initial spacers and navigation are available synchronously, but the
    // descriptor collection must not be copied once for every new message.
    expect(panel.resolveTarget('message79', 'b:3')).toBe('message79:row3');
    expect(rebuild.mock.calls.reduce((work, [rows]) => work + rows.length, 0)).toBeLessThanOrEqual(
      scopeCount * 4 * 2,
    );
    expect(snapshots.mock.calls.length).toBeLessThanOrEqual(2);
    frame();
    expect(rebuild.mock.calls.reduce((work, [rows]) => work + rows.length, 0)).toBeLessThanOrEqual(
      scopeCount * 4 * 2,
    );
    expect(panel.policy.snapshot().mountedKeys.length).toBeLessThanOrEqual(4);
  });

  it('bounds descriptor work when all message scopes are removed together', () => {
    const remove = addScopes(80);
    frame();
    const rebuild = vi.spyOn(panel.policy, 'setEntries');
    const snapshots = vi.spyOn(panel.policy, 'snapshot');
    for (const detach of remove) detach();
    expect(panel.resolveTarget('message79', 'b:3')).toBeUndefined();
    expect(rebuild.mock.calls.reduce((work, [rows]) => work + rows.length, 0)).toBeLessThanOrEqual(
      320,
    );
    expect(snapshots.mock.calls.length).toBeLessThanOrEqual(2);
    frame();
    expect(panel.policy.snapshot().mountedKeys).toEqual([]);
  });

  it('updates navigation metadata without visiting unchanged message descriptors', () => {
    const unrelatedNavigation = vi.fn(() => ({ messageId: 'other', path: 'b:0' }));
    const other = {
      ...entry,
      key: 'other',
      get navigation() {
        return unrelatedNavigation();
      },
    };
    panel.attach('other', node(), [other], vi.fn());
    panel.attach(
      'changed',
      node(),
      [{ ...entry, navigation: { messageId: 'changed', path: 'b:0' } }],
      vi.fn(),
    );
    unrelatedNavigation.mockClear();
    panel.update('changed', [{ ...entry, navigation: { messageId: 'changed', path: 'b:1' } }]);
    expect(panel.resolveTarget('changed', 'b:0')).toBeUndefined();
    expect(panel.resolveTarget('changed', 'b:1')).toBe(entry.key);
    expect(panel.resolveTarget('other', 'b:0')).toBe('other');
    expect(unrelatedNavigation).not.toHaveBeenCalled();
  });

  it('keeps source fragment order when another scope metadata changes', () => {
    const first = {
      ...entry,
      key: 'first',
      navigation: { messageId: 'same', path: 'b:0', text: 'Needle' },
    };
    const second = {
      ...entry,
      key: 'second',
      navigation: { messageId: 'same', path: 'b:0', text: 'Needle Needle' },
    };
    panel.attach('first', node(), [first], vi.fn());
    panel.attach('second', node(), [second], vi.fn());
    panel.update('first', [
      { ...first, navigation: { ...first.navigation, text: 'Updated Needle' } },
    ]);
    expect(panel.resolveTarget('same', 'b:0')).toBe('first');
    expect(panel.resolveMatch('same', 'b:0', ' needle ', 2)).toEqual({
      key: 'second',
      occurrenceInRow: 1,
    });
  });

  it('moves target ownership without exposing the old scope element or deleting the replacement', () => {
    const first = node();
    const removeFirst = panel.attach(
      'first',
      first,
      [{ ...entry, navigation: { messageId: 'm', path: 'b:0' } }],
      vi.fn(),
    );
    const oldRow = node();
    first.append(oldRow);
    panel.watch(oldRow, entry.key);
    panel.attach('second', node(), [{ ...entry, key: 'other' }], vi.fn());
    frame();
    panel.update('second', [{ ...entry, navigation: { messageId: 'm', path: 'b:1' } }]);
    expect(panel.resolveTarget('m', 'b:0')).toBeUndefined();
    expect(panel.resolveTarget('m', 'b:1')).toBe(entry.key);
    expect(panel.locate(entry.key)?.node).toBeUndefined();
    expect(panel.locate(entry.key)?.admitted).toBe(false);
    removeFirst();
    expect(panel.resolveTarget('m', 'b:1')).toBe(entry.key);
  });

  it('ignores connected retired row geometry after target ownership moves', () => {
    const first = node();
    const firstScroll = node();
    firstScroll.style.overflowY = 'auto';
    firstScroll.append(first);
    panel.attach('first', first, [entry], vi.fn());
    const oldRow = node();
    first.append(oldRow);
    panel.watch(oldRow, entry.key);
    const second = node();
    panel.attach('second', second, [{ ...entry, key: 'other' }], vi.fn());
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(28);
    panel.update('second', [entry]);
    vi.mocked(oldRow.getBoundingClientRect).mockReturnValue(new DOMRect(0, 140, 600, 300));
    vi.mocked(firstScroll.getBoundingClientRect).mockClear();
    vi.mocked(oldRow.getBoundingClientRect).mockClear();
    frame();
    expect(oldRow.getBoundingClientRect).not.toHaveBeenCalled();
    expect(panel.measuredHeight(entry.key)).toBe(28);
    expect(panel.locate(entry.key)?.height).toBe(28);
    expect(firstScroll.scrollTop).toBe(0);
    const replacement = node();
    second.append(replacement);
    vi.mocked(replacement.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 56));
    panel.watch(replacement, entry.key);
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(56);
  });

  it('retains transferred geometry when only the retired root changes width', () => {
    const group = { ...entry, kind: 'group' as const };
    const first = node();
    const oldRow = node();
    const header = node();
    header.setAttribute('data-operational-disclosure-row', '');
    vi.mocked(oldRow.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 56));
    vi.mocked(header.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 40));
    oldRow.append(header);
    first.append(oldRow);
    panel.attach('first', first, [group], vi.fn());
    panel.watch(oldRow, entry.key);
    const second = node();
    panel.attach('second', second, [{ ...entry, key: 'other' }], vi.fn());
    frame();
    window.dispatchEvent(new Event('resize'));
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(56);
    expect(panel.summaryHeight(entry.key)).toBe(40);
    panel.update('second', [group]);
    vi.mocked(first.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 300, 56));
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(56);
    expect(panel.summaryHeight(entry.key)).toBe(40);
    expect(panel.locate(entry.key)?.height).toBe(56);
    expect(panel.locate(entry.key)?.node).toBeUndefined();

    // An unmounted row keeps provisional spacer geometry across width changes;
    // it cannot certify navigation until a current node has been measured.
    vi.mocked(second.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 300, 56));
    window.dispatchEvent(new Event('resize'));
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(56);
    expect(panel.summaryHeight(entry.key)).toBe(40);
    expect(panel.locate(entry.key)?.node).toBeUndefined();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    const currentRow = node();
    const currentHeader = node();
    currentHeader.setAttribute('data-operational-disclosure-row', '');
    vi.mocked(currentRow.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 300, 84));
    vi.mocked(currentHeader.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 300, 32));
    currentRow.append(currentHeader);
    second.append(currentRow);
    panel.watch(currentRow, entry.key);
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(84);
    expect(panel.summaryHeight(entry.key)).toBe(32);
    expect(panel.locate(entry.key)?.node).toBe(currentRow);
  });

  it('does not accept a retired group header measurement after a scope transfer', () => {
    const group = { ...entry, kind: 'group' as const };
    const first = node();
    panel.attach('first', first, [group], vi.fn());
    const oldRow = node();
    const oldHeader = node();
    oldHeader.setAttribute('data-operational-disclosure-row', '');
    oldRow.append(oldHeader);
    first.append(oldRow);
    panel.watch(oldRow, entry.key);
    const second = node();
    panel.attach('second', second, [{ ...group, key: 'other' }], vi.fn());
    frame();
    window.dispatchEvent(new Event('resize'));
    frame();
    expect(panel.summaryHeight(entry.key)).toBe(28);
    panel.update('second', [group]);
    vi.mocked(oldHeader.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 200));
    vi.mocked(oldHeader.getBoundingClientRect).mockClear();
    frame();
    window.dispatchEvent(new Event('resize'));
    frame();
    expect(oldHeader.getBoundingClientRect).not.toHaveBeenCalled();
    expect(panel.summaryHeight(entry.key)).toBe(28);
  });

  it('invalidates a replacement immediately and ignores old cleanup before the batched rebuild', () => {
    const old = node();
    const removeOld = panel.attach('same', old, [entry], vi.fn());
    frame();
    expect(panel.policy.snapshot().mountedKeys).toContain(entry.key);
    const replacement = node();
    const notify = vi.fn();
    panel.attach(
      'same',
      replacement,
      [{ ...entry, navigation: { messageId: 'same', path: 'b:1' } }],
      notify,
    );
    removeOld();
    expect(panel.policy.snapshot().mountedKeys).not.toContain(entry.key);
    expect(panel.resolveTarget('same', 'b:1')).toBe(entry.key);
    expect(notify.mock.lastCall?.[0]).toEqual([
      expect.objectContaining({ type: 'spacer', admitted: false }),
    ]);
    frame();
    expect(panel.resolveTarget('same', 'b:1')).toBe(entry.key);
  });
});

describe('panel geometry lifetime', () => {
  it('maps a trimmed catalog query to the real emitted reasoning fragment', () => {
    const message: AgentMessage = {
      id: 'message',
      role: 'assistant',
      timestamp: '2026-09-28T10:00:00Z',
      contentBlocks: [
        { type: 'text', text: '<group:Prepping>Visible description.' },
        {
          type: 'thinking',
          id: 'history',
          text: Array.from({ length: 100 }, (_, i) => `**Reasoning target-${i}-end**`).join('\n\n'),
        },
        { type: 'text', text: '</group:Prepping>' },
      ],
    };
    const groups = normalizeResponseGroups(
      groupContentBlocks(message.contentBlocks!, false),
      false,
    );
    const group = groups[0];
    if (group.type !== 'content_group') throw new Error('Expected a real parsed reasoning group');
    const rows = createWindowItemProjector()(group.children, message.id, () => true, group);
    panel.attach('message', node(), rows, vi.fn());
    const expected = rows.find((row) => row.navigation.text?.includes('Reasoning target-90-end'));
    expect(expected).toBeDefined();
    for (const query of ['Reasoning target-90-end', ' Reasoning target-90-end ']) {
      const [match] = findChatSearchMatches([message], query, new Map([[message.id, 'turn']]));
      expect(match).toBeDefined();
      expect(
        panel.resolveMatch(message.id, match.blockPath, query, match.occurrenceInBlock),
      ).toEqual({ key: expected!.key, occurrenceInRow: 0 });
    }
  });

  it('maps repeated block matches to the correct emitted fragment and local occurrence', () => {
    const entries = ['needle', 'other', 'needle needle'].map((text, index) => ({
      ...entry,
      key: `fragment-${index}`,
      navigation: { messageId: 'message', path: 'b:0:c:1', text },
    }));
    panel.attach('message', node(), entries, vi.fn());
    expect(panel.resolveMatch('message', 'b:0:c:1', 'needle', 0)).toEqual({
      key: 'fragment-0',
      occurrenceInRow: 0,
    });
    expect(panel.resolveMatch('message', 'b:0:c:1', 'NEEDLE', 1)).toEqual({
      key: 'fragment-2',
      occurrenceInRow: 0,
    });
    expect(panel.resolveMatch('message', 'b:0:c:1', 'needle', 2)).toEqual({
      key: 'fragment-2',
      occurrenceInRow: 1,
    });
    expect(panel.resolveMatch('message', 'b:0:c:1', 'absent', 0)).toBeUndefined();
  });

  it('resolves current source paths to canonical rows without synchronous geometry reads', () => {
    const root = node();
    const original = { ...entry, navigation: { messageId: 'message', path: 'b:2' } };
    panel.attach('message', root, [original], vi.fn());
    frame();
    vi.mocked(root.getBoundingClientRect).mockClear();
    expect(panel.resolveTarget('message', 'b:2')).toBe(entry.key);
    expect(panel.resolveTarget('other-message', 'b:2')).toBeUndefined();
    panel.update('message', [{ ...original, navigation: { messageId: 'message', path: 'b:3' } }]);
    expect(panel.resolveTarget('message', 'b:2')).toBeUndefined();
    expect(panel.resolveTarget('message', 'b:3')).toBe(entry.key);
    expect(root.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it('does not let a cancelled navigation release a newer lease on the same row', () => {
    panel.attach('message', node(2000), [entry], vi.fn());
    frame();
    const first = {};
    const second = {};
    panel.pin(entry.key, true, first);
    panel.pin(entry.key, true, second);
    panel.pin(entry.key, false, first);
    expect(panel.policy.snapshot().pinnedKeys).toEqual([entry.key]);
    panel.pin(entry.key, false, second);
    expect(panel.policy.snapshot().pinnedKeys).toEqual([]);
  });

  it('releases the focus pin when its row is destroyed without a blur event', () => {
    panel.attach('message', node(2000), [entry], vi.fn());
    frame();
    const row = node();
    row.tabIndex = 0;
    const watch = panel.watch(row, entry.key);
    row.focus();
    expect(panel.policy.snapshot().pinnedKeys).toEqual([entry.key]);
    watch.destroy();
    row.remove();
    expect(panel.policy.snapshot().pinnedKeys).toEqual([]);
  });

  it('keeps focus retained when a navigation pin on the same row is released', () => {
    panel.attach('message', node(2000), [entry], vi.fn());
    frame();
    const row = node();
    row.tabIndex = 0;
    panel.watch(row, entry.key);
    row.focus();
    panel.pin(entry.key, true);
    panel.pin(entry.key, false);
    expect(panel.policy.snapshot().pinnedKeys).toEqual([entry.key]);
  });

  it('does not admit rows through a zero-width horizontal clipping ancestor', () => {
    const clip = node();
    clip.style.overflowX = 'hidden';
    vi.mocked(clip.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 0, 800));
    const root = node();
    clip.append(root);
    panel.attach(
      'message',
      root,
      Array.from({ length: 40 }, (_, index) => ({ ...entry, key: `row${index}` })),
      vi.fn(),
    );
    frame();
    expect(panel.policy.snapshot().visibleKeys).toEqual([]);
    expect(panel.policy.snapshot().mountedKeys).toEqual([]);
  });

  it('ignores an old row blur after a same-key replacement takes focus', async () => {
    const root = node(2000);
    panel.attach('message', root, [entry], vi.fn());
    frame();
    const old = node();
    old.tabIndex = 0;
    const watch = panel.watch(old, entry.key);
    old.focus();
    old.dispatchEvent(new FocusEvent('focusout'));
    watch.destroy();
    old.remove();
    const replacement = node();
    replacement.tabIndex = 0;
    panel.watch(replacement, entry.key);
    replacement.focus();
    await Promise.resolve();
    expect(document.activeElement).toBe(replacement);
    expect(panel.policy.snapshot().pinnedKeys).toEqual([entry.key]);
  });

  for (const zoom of [1, 2]) {
    it(`locates and restores document scroll anchors at zoom ${zoom}`, () => {
      const scroll = document.documentElement;
      const offset = vi.spyOn(scroll, 'offsetWidth', 'get').mockReturnValue(600);
      vi.spyOn(scroll, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, -500 * zoom, 600 * zoom, 4000),
      );
      Object.defineProperty(document, 'scrollingElement', { configurable: true, value: scroll });
      scroll.scrollTop = 500;
      const root = node(100);
      vi.spyOn(root, 'offsetWidth', 'get').mockReturnValue(600 / zoom);
      const row = node(100);
      root.append(row);
      panel.attach('message', root, [entry], vi.fn());
      panel.watch(row, entry.key);
      frame();
      expect(panel.locate(entry.key)).toMatchObject({ scrollRoot: scroll, top: 500 + 100 / zoom });
      vi.mocked(root.getBoundingClientRect).mockReturnValue(new DOMRect(0, 140, 600, 28));
      vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 140, 600, 28));
      window.dispatchEvent(new Event('resize'));
      frame();
      expect(scroll.scrollTop).toBe(500 + 40 / zoom);
      offset.mockRestore();
    });
  }

  it('admits spacer-only rows in a zero-width shrink-to-fit container', () => {
    const root = node();
    vi.mocked(root.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 0, 28));
    panel.attach('message', root, [entry], vi.fn());
    frame();
    expect(panel.policy.snapshot().visibleKeys).toEqual([entry.key]);
    expect(panel.policy.snapshot().mountedKeys).toEqual([entry.key]);
  });

  it('locates rows through a non-scrolling auto-overflow wrapper', () => {
    const scroll = node();
    scroll.style.overflowY = 'auto';
    vi.spyOn(scroll, 'clientHeight', 'get').mockReturnValue(300);
    vi.spyOn(scroll, 'scrollHeight', 'get').mockReturnValue(3000);
    const wrapper = node();
    wrapper.style.overflowY = 'auto';
    vi.spyOn(wrapper, 'clientHeight', 'get').mockReturnValue(2800);
    vi.spyOn(wrapper, 'scrollHeight', 'get').mockReturnValue(2800);
    scroll.append(wrapper);
    const root = node();
    wrapper.append(root);
    panel.attach('message', root, [entry], vi.fn());
    frame();
    expect(panel.locate(entry.key)?.scrollRoot).toBe(scroll);
  });

  it('returns scroll coordinates in the scrollport units under CSS zoom', () => {
    const scroll = node();
    scroll.style.overflowY = 'auto';
    scroll.scrollTop = 10;
    Object.defineProperty(scroll, 'offsetWidth', { value: 300 });
    const root = node();
    Object.defineProperty(root, 'offsetWidth', { value: 300 });
    scroll.append(root);
    panel.attach('message', root, [entry, { ...entry, key: 'second' }], vi.fn());
    frame();
    expect(panel.locate('second')).toMatchObject({ scrollRoot: scroll, top: 38, height: 28 });
  });

  it('reprojects standalone renderers after an ancestor or document scroll', () => {
    const root = node(2000);
    panel.attach('message', root, [entry], vi.fn());
    frame();
    expect(panel.policy.snapshot().visibleKeys).toEqual([]);
    vi.mocked(root.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 28));
    window.dispatchEvent(new Event('scroll'));
    frame();
    expect(panel.policy.snapshot().visibleKeys).toEqual([entry.key]);
  });

  it('rejects delayed geometry from the previous attachment even for the same key', () => {
    const old = node();
    panel.attach('message', old, [entry], vi.fn());
    phases.reads.shift()!();
    const replacement = node(2000);
    panel.attach('message', replacement, [entry], vi.fn());
    phases.writes.shift()!();
    expect(panel.policy.snapshot().mountedKeys).toEqual([]);
    frame();
    expect(panel.policy.snapshot().visibleKeys).toEqual([]);
  });

  it('does not submit hidden or zero row heights to the positive measurement API', () => {
    const parent = node();
    parent.style.visibility = 'hidden';
    const root = node();
    const row = node();
    parent.append(root);
    root.append(row);
    panel.attach('message', root, [entry], vi.fn());
    panel.watch(row, entry.key);
    const measure = vi.spyOn(panel.policy, 'measure');
    frame();
    expect(measure).toHaveBeenLastCalledWith([]);
    parent.style.visibility = 'visible';
    vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect());
    panel.pin(entry.key, false);
    frame();
    expect(measure).toHaveBeenLastCalledWith([]);
  });
});

describe('completed navigation geometry', () => {
  it('reports actual clipped row visibility instead of projected admission without layout reads', () => {
    const clip = node();
    clip.style.overflowY = 'hidden';
    vi.mocked(clip.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 300));
    const root = node();
    const row = node(1200);
    clip.append(root);
    root.append(row);
    panel.attach('message', root, [entry], vi.fn());
    panel.watch(row, entry.key);
    const requested = panel.refreshGeometry();
    frame();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    document.documentElement.scrollTop = 1;
    frame();
    expect(panel.locate(entry.key)).toMatchObject({
      admitted: true,
      observation: { visible: false },
    });
    expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(requested);
    // Model the scroll responsible for moving the actual row into the clip.
    document.documentElement.scrollTop = 1100;
    vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 100, 600, 28));
    const afterScroll = panel.refreshGeometry();
    expect(panel.locate(entry.key)!.observation!.revision).toBeLessThanOrEqual(afterScroll);
    frame();
    vi.mocked(row.getBoundingClientRect).mockClear();
    vi.mocked(root.getBoundingClientRect).mockClear();
    vi.mocked(clip.getBoundingClientRect).mockClear();
    expect(panel.locate(entry.key)!.observation).toMatchObject({ visible: true });
    expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(afterScroll);
    expect(row.getBoundingClientRect).not.toHaveBeenCalled();
    expect(root.getBoundingClientRect).not.toHaveBeenCalled();
    expect(clip.getBoundingClientRect).not.toHaveBeenCalled();
  });

  it('requires a read started after refresh and rejects a metadata update during its write gap', () => {
    const root = node();
    const row = node();
    root.append(row);
    panel.attach('message', root, [entry], vi.fn());
    panel.watch(row, entry.key);
    frame();
    panel.refreshGeometry();
    phases.reads.shift()!();
    const requested = panel.refreshGeometry();
    phases.writes.shift()!();
    expect(panel.locate(entry.key)!.observation!.revision).toBeLessThanOrEqual(requested);
    phases.reads.shift()!();
    panel.update('message', [{ ...entry, navigation: { messageId: 'message', path: 'b:1' } }]);
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    phases.writes.shift()!();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    frame();
    expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(requested);
  });

  it('cannot certify a transferred or replaced row using its retired owner observation', () => {
    const old = node();
    const row = node();
    old.append(row);
    const detach = panel.attach('old', old, [entry], vi.fn());
    panel.watch(row, entry.key);
    frame();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    frame();
    expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
    const replacement = node();
    panel.attach('new', replacement, [entry], vi.fn());
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    detach();
    frame();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    const next = node();
    replacement.append(next);
    panel.watch(next, entry.key);
    panel.refreshGeometry();
    frame();
    expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
    next.remove();
    expect(panel.locate(entry.key)?.observation).toBeUndefined();
    panel.dispose();
    expect(panel.locate(entry.key)).toBeUndefined();
  });
});

it('does not certify a row straddling a zero-height vertical clip', () => {
  const clip = node(10);
  clip.style.overflowY = 'hidden';
  vi.mocked(clip.getBoundingClientRect).mockReturnValue(new DOMRect(0, 10, 600, 0));
  const root = node();
  const row = node();
  clip.append(root);
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  panel.watch(row, entry.key);
  panel.pin(entry.key, true);
  const requested = panel.refreshGeometry();
  frame();
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  expect(panel.locate(entry.key)?.admitted).toBe(true);
  expect(panel.locate(entry.key)?.observation?.visible).toBe(false);
  expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(requested);
});

it('does not certify pre-publication geometry when admission moves the target', () => {
  const clip = node();
  clip.style.overflowY = 'hidden';
  vi.mocked(clip.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 300));
  const root = node();
  const row = node(100);
  clip.append(root);
  root.append(row);
  panel.attach('message', root, [entry], (segments) => {
    if (segments.some((segment) => segment.admitted)) {
      vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 500, 600, 28));
      // Model scroll activity accompanying the publication, not anchor repair.
      document.documentElement.scrollTop = 1;
    }
  });
  panel.watch(row, entry.key);
  panel.pin(entry.key, true);
  frame();
  expect(panel.locate(entry.key)?.admitted).toBe(true);
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(false);
});

it('does not certify visibility through disjoint vertical clipping ancestors', () => {
  const outer = node();
  outer.style.overflowY = 'hidden';
  vi.mocked(outer.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 50));
  const inner = node(100);
  inner.style.overflowY = 'hidden';
  vi.mocked(inner.getBoundingClientRect).mockReturnValue(new DOMRect(0, 100, 600, 100));
  const root = node();
  const row = node();
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 200));
  outer.append(inner);
  inner.append(root);
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  panel.watch(row, entry.key);
  panel.pin(entry.key, true);
  frame();
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  expect(panel.locate(entry.key)?.admitted).toBe(true);
  expect(panel.locate(entry.key)?.observation?.visible).toBe(false);
});

it('invalidates height-only publication and settles unchanged visible geometry', () => {
  const clip = node();
  clip.style.overflowY = 'hidden';
  vi.mocked(clip.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 300));
  const root = node();
  const row = node();
  clip.append(root);
  root.append(row);
  const notify = vi.fn((segments: WindowSegment[]) => {
    if (segments[0]?.height === 56) {
      for (const element of [root, row])
        vi.mocked(element.getBoundingClientRect).mockReturnValue(new DOMRect(0, 500, 600, 56));
      document.documentElement.scrollTop = 1;
    }
  });
  panel.attach('message', root, [entry], notify);
  panel.watch(row, entry.key);
  panel.pin(entry.key, true);
  frame();
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
  const previousSegments = notify.mock.calls.at(-1)![0];
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 56));
  panel.refreshGeometry();
  frame();
  expect(notify.mock.calls.at(-1)![0]).toEqual([{ ...previousSegments[0], height: 56 }]);
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(false);
  for (const element of [root, row])
    vi.mocked(element.getBoundingClientRect).mockReturnValue(new DOMRect(0, 100, 600, 56));
  document.documentElement.scrollTop = 2;
  const requested = panel.refreshGeometry();
  const publications = notify.mock.calls.length;
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
  expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(requested);
  panel.refreshGeometry();
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
  expect(notify).toHaveBeenCalledTimes(publications);
});

it('refreshes navigation evidence after an anchor correction changes the read scroll position', () => {
  const scroll = document.documentElement;
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: scroll });
  scroll.scrollTop = 0;
  let layoutTop = 100;
  const root = node();
  const row = node();
  for (const element of [root, row])
    vi.mocked(element.getBoundingClientRect).mockImplementation(
      () => new DOMRect(0, layoutTop - scroll.scrollTop, 600, 28),
    );
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  panel.watch(row, entry.key);
  frame();
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  const previous = panel.locate(entry.key)!.observation!.revision;
  layoutTop = 200;
  panel.refreshGeometry();
  frame();
  expect(scroll.scrollTop).toBe(100);
  expect(panel.locate(entry.key)?.observation).toBeUndefined();
  frame();
  expect(panel.locate(entry.key)?.observation?.visible).toBe(true);
  expect(panel.locate(entry.key)!.observation!.revision).toBeGreaterThan(previous);
});

it('anchors a visible group header before a moving child in the same scrollport', () => {
  const scroll = document.documentElement;
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: scroll });
  scroll.scrollTop = 100;
  const groupEntry = { key: 'group', kind: 'group' as const, estimatedHeight: 140 };
  const root = node(80);
  const group = node(80);
  const header = node(80);
  header.setAttribute('data-operational-disclosure-row', '');
  vi.mocked(group.getBoundingClientRect).mockReturnValue(new DOMRect(0, 80, 600, 140));
  root.append(group);
  group.append(header);
  const children = node(108);
  const child = node(108);
  group.append(children);
  children.append(child);
  panel.attach('message', root, [groupEntry], vi.fn());
  panel.watch(group, groupEntry.key);
  panel.attach('details', children, [entry], vi.fn());
  panel.watch(child, entry.key);
  frame();
  frame();
  // Collapsing details below the visible header must not move the reader.
  for (const element of [children, child])
    vi.mocked(element.getBoundingClientRect).mockReturnValue(new DOMRect(0, 98, 600, 28));
  panel.refreshGeometry();
  frame();
  expect(scroll.scrollTop).toBe(100);
  // Real movement above the header still needs a scroll correction.
  for (const element of [root, group, header])
    vi.mocked(element.getBoundingClientRect).mockReturnValue(new DOMRect(0, 120, 600, 28));
  panel.refreshGeometry();
  frame();
  expect(scroll.scrollTop).toBe(140);
});

it('retains zero-height current rows without shifting later navigation or scroll anchors', () => {
  const root = node();
  const empty = node();
  const positive = node();
  vi.mocked(empty.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 0));
  root.append(empty, positive);
  const next = { ...entry, key: 'positive' };
  panel.attach('message', root, [entry, next], vi.fn());
  panel.watch(empty, entry.key);
  panel.watch(positive, next.key);
  frame();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(0);
  expect(panel.locate(next.key)?.top).toBe(0);
  expect(panel.locate(entry.key)?.observation?.visible).toBe(false);
  expect(panel.locate(next.key)?.observation?.visible).toBe(true);
  // A descriptor refresh must retain its positive policy estimate while the
  // adapter continues using the actual zero extent for navigation geometry.
  panel.update('message', [entry, { ...next }]);
  expect(() => frame()).not.toThrow();
  panel.refreshGeometry();
  frame();
  expect(document.documentElement.scrollTop).toBe(0);
  expect(panel.locate(next.key)?.top).toBe(0);
});

it('does not replace retained row geometry with a hidden ancestor zero measurement', () => {
  const clip = node();
  const root = node();
  const row = node();
  clip.append(root);
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  panel.watch(row, entry.key);
  frame();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
  clip.style.display = 'none';
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 0, 0));
  panel.refreshGeometry();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
});

it('settles an intrinsically empty root and retains zero through remount', () => {
  const root = node();
  let rootHeight = 28;
  let row: HTMLElement | undefined;
  let watcher: ReturnType<typeof panel.watch> | undefined;
  let mounts = 0;
  vi.mocked(root.getBoundingClientRect).mockImplementation(
    () => new DOMRect(0, 0, 600, rootHeight),
  );
  const notify = (segments: WindowSegment[]) => {
    const admitted = segments.some((segment) => segment.type === 'row' && segment.admitted);
    if (admitted && !row) {
      row = node();
      vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 0));
      root.append(row);
      watcher = panel.watch(row, entry.key);
      mounts++;
    } else if (!admitted && row) {
      watcher?.destroy();
      row.remove();
      row = undefined;
    }
    rootHeight = admitted ? 0 : segments.reduce((height, segment) => height + segment.height, 0);
  };
  let detach = panel.attach('message', root, [entry], notify);
  for (let count = 0; count < 8; count++) frame();
  expect(panel.measuredHeight(entry.key)).toBe(0);
  expect(rootHeight).toBe(0);
  expect(mounts).toBe(1);
  expect(phases.reads).toHaveLength(0);
  detach();
  watcher?.destroy();
  row?.remove();
  row = undefined;
  detach = panel.attach('message', root, [entry], notify);
  for (let count = 0; count < 8; count++) frame();
  expect(panel.measuredHeight(entry.key)).toBe(0);
  expect(rootHeight).toBe(0);
  expect(mounts).toBeLessThanOrEqual(2);
  expect(phases.reads).toHaveLength(0);
  detach();
});

it.each([
  { height: 0, completed: false },
  { height: 7, completed: false },
  { height: 0, completed: true },
  { height: 7, completed: true },
])(
  'restores natural row geometry after entrance height $height, completed=$completed',
  ({ height, completed }) => {
    const root = node();
    const row = node();
    row.dataset.operationalWindowKey = entry.key;
    const tool = document.createElement('div');
    tool.dataset.toolEntry = '';
    tool.style.height = `${height}px`;
    tool.style.overflow = 'hidden';
    row.append(tool);
    root.append(row);
    vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, height));
    panel.attach('message', root, [entry], vi.fn());
    const watcher = panel.watch(row, entry.key);
    frame();
    frame();
    expect(panel.measuredHeight(entry.key)).toBe(height);
    if (completed) {
      tool.style.height = '';
      vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 28));
    }
    watcher.destroy();
    row.remove();
    frame();
    expect(panel.locate(entry.key)?.height).toBe(28);
  },
);

it('does not discard a parent measurement for a nested row entrance', () => {
  const root = node();
  const row = node();
  row.dataset.operationalWindowKey = entry.key;
  const child = document.createElement('div');
  child.dataset.operationalWindowKey = 'nested';
  const tool = document.createElement('div');
  tool.dataset.toolEntry = '';
  tool.style.height = '7px';
  child.append(tool);
  row.append(child);
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  const watcher = panel.watch(row, entry.key);
  frame();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
  watcher.destroy();
  row.remove();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
});

it('retains the last measurement when an entrance completed before eviction', () => {
  const root = node();
  const row = node();
  row.dataset.operationalWindowKey = entry.key;
  const tool = document.createElement('div');
  tool.dataset.toolEntry = '';
  tool.style.height = '7px';
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 7));
  row.append(tool);
  root.append(row);
  panel.attach('message', root, [entry], vi.fn());
  const watcher = panel.watch(row, entry.key);
  frame();
  frame();
  tool.style.height = '';
  vi.mocked(row.getBoundingClientRect).mockReturnValue(new DOMRect(0, 0, 600, 28));
  panel.refreshGeometry();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
  watcher.destroy();
  row.remove();
  frame();
  expect(panel.measuredHeight(entry.key)).toBe(28);
});

it('does not let a retired entrance watcher clear a transferred row measurement', () => {
  const root = node();
  const row = node();
  row.dataset.operationalWindowKey = entry.key;
  const tool = document.createElement('div');
  tool.dataset.toolEntry = '';
  tool.style.height = '7px';
  row.append(tool);
  root.append(row);
  panel.attach('old', root, [entry], vi.fn());
  const watcher = panel.watch(row, entry.key);
  frame();
  frame();
  const replacement = node();
  panel.attach('new', replacement, [entry], vi.fn());
  const replacementRow = node();
  replacement.append(replacementRow);
  panel.watch(replacementRow, entry.key);
  frame();
  frame();
  watcher.destroy();
  expect(panel.measuredHeight(entry.key)).toBe(28);
});

describe('OperationalWindow reactivity after row eviction', () => {
  type ReactivityRowItem = { key: string; kind: 'tool'; estimatedHeight: number };
  type PanelOwner = ReturnType<typeof provideOperationalPanel>;

  function mockWindowRect(container: HTMLElement, top: number) {
    const windowEl = container.querySelector<HTMLElement>('[data-operational-window="main"]');
    if (!windowEl) throw new Error('Expected main operational window');
    vi.spyOn(windowEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 600, 1680));
    Object.defineProperty(windowEl, 'offsetWidth', { configurable: true, value: 600 });
    Object.defineProperty(windowEl, 'offsetHeight', { configurable: true, value: 1680 });
    for (const row of windowEl.querySelectorAll<HTMLElement>('[data-operational-window-key]')) {
      vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 600, 28));
    }
    return windowEl;
  }

  async function runFrames(container: HTMLElement, top: number, count: number) {
    for (let i = 0; i < count; i++) {
      mockWindowRect(container, top);
      frame();
      await tick();
    }
  }

  it('keeps rendering newly admitted rows after eviction and an items estimate update', async () => {
    const initialItems: ReactivityRowItem[] = Array.from({ length: 60 }, (_, index) => ({
      key: `row-${index}`,
      kind: 'tool',
      estimatedHeight: index >= 50 ? 1 : 28,
    }));
    let owner!: PanelOwner;
    const onReady = (p: PanelOwner) => (owner = p);
    const view = render(OperationalWindowReactivityHost, {
      items: initialItems,
      teardownTick: 0,
      ready: onReady,
    });
    expect(owner).toBeDefined();
    // Place the top rows in the viewport and admit them.
    await runFrames(view.container, 0, 6);
    expect(view.container.querySelector('[data-test-row="row-0"]')).not.toBeNull();

    // Scroll far down so row-0 is evicted during a single frame publish while a
    // derived read happens inside its teardown, then immediately update items
    // before another frame publish can run (as tool entrance settlement does).
    mockWindowRect(view.container, -1350);
    frame();
    await tick();
    expect(view.container.querySelector('[data-test-row="row-0"]')).toBeNull();

    // Update estimatedHeight on the tail rows (as tool entrance settlement does).
    const settledItems: ReactivityRowItem[] = initialItems.map((item) => ({
      ...item,
      estimatedHeight: 28,
    }));
    await view.rerender({ items: settledItems, teardownTick: 1, ready: onReady });

    // Admit the tail rows at the bottom of the window.
    await runFrames(view.container, -1400, 12);
    expect(owner.policy.snapshot().mountedKeys).toContain('row-59');
    expect(view.container.querySelector('[data-test-row="row-59"]')).not.toBeNull();
  });

  it('keeps rendering newly admitted rows after eviction and a sibling window attach displacement', async () => {
    const initialItems: ReactivityRowItem[] = Array.from({ length: 60 }, (_, index) => ({
      key: `row-${index}`,
      kind: 'tool',
      estimatedHeight: 28,
    }));
    let owner!: PanelOwner;
    const onReady = (p: PanelOwner) => (owner = p);
    const view = render(OperationalWindowReactivityHost, {
      items: initialItems,
      teardownTick: 0,
      ready: onReady,
    });
    expect(owner).toBeDefined();
    await runFrames(view.container, 0, 6);
    expect(view.container.querySelector('[data-test-row="row-0"]')).not.toBeNull();

    // Evict top rows in a single frame with a derived read in teardown, then
    // immediately mount a sibling OperationalWindow that displaces a key.
    mockWindowRect(view.container, -1200);
    frame();
    await tick();
    expect(view.container.querySelector('[data-test-row="row-0"]')).toBeNull();

    // Mount a sibling OperationalWindow that displaces one key from the main window.
    await view.rerender({
      items: initialItems,
      teardownTick: 1,
      showSecond: true,
      secondItems: [{ key: 'row-45', kind: 'tool', estimatedHeight: 28 }],
      ready: onReady,
    });
    await tick();
    expect(view.container.querySelector('[data-test-row="row-45"]')).toBeNull();

    // Subsequent frame admission on the main window must still render new rows.
    await runFrames(view.container, -1400, 12);
    expect(owner.policy.snapshot().mountedKeys).toContain('row-59');
    expect(view.container.querySelector('[data-test-row="row-59"]')).not.toBeNull();
  });
});
