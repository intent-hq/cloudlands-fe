// @vitest-environment jsdom
import { fireEvent, render, waitFor, within } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import CollectionHarness from './CollectionHarness.svelte';
import CollectionStateHarness from './CollectionStateHarness.svelte';
import { collectionFixtures } from './collection.fixtures';
import { collectionMetadata } from './collection.meta';
import { parsePatternMetadata } from '../pattern-metadata';

afterEach(() => vi.restoreAllMocks());

function rect(top: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    left: 0,
    right: 240,
    bottom: top + 48,
    width: 240,
    height: 48,
    toJSON: () => ({}),
  };
}

describe('collection pattern', () => {
  it('keeps passive rows resident and leaves keys and nested drafts with their owner', async () => {
    const view = render(CollectionStateHarness, { props: { count: 205, passive: true } });
    const list = within(view.container).getByRole('list', { name: 'Passive collection' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(205);
    expect(rows.every((row) => !row.hasAttribute('tabindex'))).toBe(true);
    expect(list.hasAttribute('data-virtualized')).toBe(false);

    const input = within(rows[1]).getByRole('textbox', { name: 'Edit Row 1' });
    input.focus();
    await fireEvent.input(input, { target: { value: 'Draft stays here' } });
    for (const key of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' ', 'r']) {
      expect(await fireEvent.keyDown(rows[1], { key })).toBe(true);
      expect(await fireEvent.keyDown(input, { key })).toBe(true);
    }
    expect(document.activeElement).toBe(input);
    await fireEvent.pointerMove(rows[1]);
    expect(list.querySelector('[data-highlighted], [data-proximity-highlight]')).toBeNull();

    await view.rerender({ count: 205, passive: true, prepend: true });
    expect(within(list).getAllByRole('listitem')).toHaveLength(206);
    expect(within(list).getByRole('textbox', { name: 'Edit Row 1' })).toBe(input);
    expect((input as HTMLInputElement).value).toBe('Draft stays here');
    expect(document.activeElement).toBe(input);
  });

  it('merges contiguous selections and toggles selection by keyboard', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function () {
      const index = Number(this.getAttribute('data-list-index') ?? 0);
      return rect(index * 48);
    });
    const { container } = render(CollectionHarness);
    const list = within(container).getByRole('listbox', { name: 'Test collection' });
    const options = within(list).getAllByRole('option');

    await waitFor(() => expect(container.querySelectorAll('.bg-selected')).toHaveLength(1));
    expect(options[1].getAttribute('aria-selected')).toBe('true');
    expect(options[2].getAttribute('aria-selected')).toBe('true');

    options[1].focus();
    await fireEvent.keyDown(options[1], { key: ' ' });
    expect(options[1].getAttribute('aria-selected')).toBe('false');
    expect(options[2].getAttribute('aria-selected')).toBe('true');
  });

  it('uses roving focus for arrows and typeahead', async () => {
    const { container } = render(CollectionHarness);
    const list = within(container).getByRole('listbox', { name: 'Test collection' });
    const options = within(list).getAllByRole('option');
    options[0].focus();

    await fireEvent.keyDown(options[0], { key: 'ArrowDown' });
    await waitFor(() => expect(document.activeElement).toBe(options[1]));
    await fireEvent.keyDown(options[1], { key: 'b' });
    await waitFor(() => expect(document.activeElement).toBe(options[2]));
  });

  it('reveals row actions to focus without changing row selection', async () => {
    const { container } = render(CollectionHarness);
    const list = within(container).getByRole('listbox', { name: 'Test collection' });
    const first = within(list).getAllByRole('option')[0];
    const action = within(first).getByRole('button', { name: 'Act on Alpha' });
    const actions = first.querySelector('[data-slot="row-actions"]');

    action.focus();
    await waitFor(() => expect(actions?.getAttribute('data-revealed')).toBe('true'));
    await fireEvent.click(action);
    expect(within(container).getByRole('status', { name: 'Action count' }).textContent).toBe('1');
    expect(first.getAttribute('aria-selected')).toBe('false');
  });

  it('dispatches overflow actions by stable id without changing row selection', async () => {
    const { container } = render(CollectionHarness);
    const list = within(container).getByRole('listbox', { name: 'Test collection' });
    const first = within(list).getAllByRole('option')[0];

    await fireEvent.click(within(first).getByRole('button', { name: 'More actions for Alpha' }));
    const details = await within(document.body).findByRole('menuitemcheckbox', {
      name: 'More about Alpha',
    });
    expect(details.getAttribute('aria-checked')).toBe('true');
    expect(details.querySelector('kbd')?.textContent).toBe('⌘I');
    await fireEvent.click(details);

    expect(within(container).getByRole('status', { name: 'Last action' }).textContent).toBe(
      'details',
    );
    expect(first.getAttribute('aria-selected')).toBe('false');
  });

  it('leaves arrow keys owned by a nested input', async () => {
    const { container } = render(CollectionHarness);
    const list = within(container).getByRole('listbox', { name: 'Test collection' });
    const first = within(list).getAllByRole('option')[0];
    const input = within(first).getByRole('textbox', { name: 'Edit Alpha' });

    input.focus();
    expect(await fireEvent.keyDown(input, { key: 'ArrowDown' })).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('covers the required state fixtures', () => {
    expect(() => parsePatternMetadata(collectionMetadata)).not.toThrow();
    expect(collectionFixtures.flatMap(({ states }) => states)).toEqual(
      expect.arrayContaining([
        'overflow-open',
        'card-inset',
        'empty',
        'loading',
        'error',
        'virtualized',
        'reduced-motion',
      ]),
    );
  });

  it('uses default states and virtualizes collections above the threshold', () => {
    const loading = render(CollectionStateHarness, { props: { status: 'loading' } });
    const loadingState = within(loading.container).getByRole('status', { name: 'Loading' });
    expect(loadingState.getAttribute('data-recipe')).toBe('list');
    expect(loading.container.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(3);
    loading.unmount();

    const failed = render(CollectionStateHarness, { props: { status: 'error' } });
    const errorState = within(failed.container).getByRole('alert');
    expect(errorState.getAttribute('data-state-kind')).toBe('error');
    expect(errorState.getAttribute('data-severity')).toBe('routine');
    expect(errorState.getAttribute('data-density')).toBe('compact');
    failed.unmount();

    const empty = render(CollectionStateHarness);
    expect(empty.container.textContent).toContain('No items');
    expect(
      empty.container.querySelector('[data-state-kind="empty"]')?.getAttribute('data-density'),
    ).toBe('compact');
    empty.unmount();

    const virtualized = render(CollectionStateHarness, { props: { count: 205 } });
    const list = virtualized.container.querySelector('[data-slot="list-view"]');
    expect(list?.getAttribute('data-virtualized')).toBe('true');
    expect(virtualized.container.querySelectorAll('[data-list-index]').length).toBeLessThan(205);
  });

  it('preserves proximity hover highlight when items update while the list stays non-empty', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const indexAttr = this.getAttribute('data-list-index');
      if (indexAttr !== null) {
        return rect(Number(indexAttr) * 48);
      }
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 240,
        bottom: 192,
        width: 240,
        height: 192,
        toJSON: () => ({}),
      };
    });

    const view = render(CollectionStateHarness, { props: { count: 3 } });
    const row1 = view.container.querySelector<HTMLElement>('[data-list-index="1"]')!;
    await fireEvent.pointerEnter(row1, { clientX: 40, clientY: 64 });
    await fireEvent.pointerMove(row1, { clientX: 40, clientY: 64 });

    await waitFor(() => {
      expect(row1.getAttribute('data-highlighted')).toBe('true');
      expect(view.container.querySelector('[data-proximity-highlight="hover"]')).not.toBeNull();
    });

    await view.rerender({ count: 4 });

    expect(
      view.container.querySelector('[data-list-index="1"]')?.getAttribute('data-highlighted'),
    ).toBe('true');
    expect(view.container.querySelector('[data-proximity-highlight="hover"]')).not.toBeNull();

    await view.rerender({ count: 0 });
    expect(view.container.querySelector('[data-proximity-highlight="hover"]')).toBeNull();
  });

  it('keeps both keyed rows measurable and highlightable after swapping their order', async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement,
    ) {
      const indexAttr = this.getAttribute('data-list-index');
      if (indexAttr !== null) {
        return rect(Number(indexAttr) * 48);
      }
      return {
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 240,
        bottom: 96,
        width: 240,
        height: 96,
        toJSON: () => ({}),
      };
    });

    const view = render(CollectionStateHarness, { props: { count: 2, reverse: false } });
    const list = within(view.container).getByRole('list');
    const [initialRow0, initialRow1] = within(list).getAllByRole('listitem');
    expect(initialRow0.textContent).toContain('Row 0');
    expect(initialRow1.textContent).toContain('Row 1');

    await view.rerender({ count: 2, reverse: true });

    const [swappedRow0, swappedRow1] = within(list).getAllByRole('listitem');
    expect(swappedRow0).toBe(initialRow1);
    expect(swappedRow1).toBe(initialRow0);
    expect(swappedRow0.getAttribute('data-list-index')).toBe('0');
    expect(swappedRow1.getAttribute('data-list-index')).toBe('1');

    await fireEvent.pointerEnter(swappedRow0, { clientX: 40, clientY: 16 });
    await fireEvent.pointerMove(swappedRow0, { clientX: 40, clientY: 16 });
    await waitFor(() => {
      expect(swappedRow0.getAttribute('data-highlighted')).toBe('true');
      expect(swappedRow1.hasAttribute('data-highlighted')).toBe(false);
      expect(view.container.querySelector('[data-proximity-highlight="hover"]')).not.toBeNull();
    });

    await fireEvent.pointerMove(swappedRow1, { clientX: 40, clientY: 64 });
    await waitFor(() => {
      expect(swappedRow1.getAttribute('data-highlighted')).toBe('true');
      expect(swappedRow0.hasAttribute('data-highlighted')).toBe(false);
      expect(view.container.querySelector('[data-proximity-highlight="hover"]')).not.toBeNull();
    });
  });
});
