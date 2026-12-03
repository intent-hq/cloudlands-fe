/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SkillInfo } from '$store/renderer/slices/skills/skills-types';
import SlashSkillSuggestionList from './SlashSkillSuggestionList.svelte';

const items: SkillInfo[] = [
  {
    name: 'review',
    description: 'Review a change',
    location: '/skills/review',
  },
  {
    name: 'research',
    description: 'Research a topic',
    location: '/skills/research',
  },
];

describe('SlashSkillSuggestionList', () => {
  afterEach(cleanup);

  it('renders localized loading, error, and empty states', () => {
    const onSelect = vi.fn();
    const view = render(SlashSkillSuggestionList, { props: { loading: true, onSelect } });
    expect(screen.getByRole('status').textContent).toContain('Loading skills');

    view.rerender({ loading: false, error: 'wire failure', onSelect });
    expect(screen.getByRole('alert').textContent).toContain('Failed to load skills');
    expect(screen.queryByText('wire failure')).toBeNull();

    view.rerender({ error: null, items: [], onSelect });
    expect(screen.getByRole('status').textContent).toContain('No matching skills');
  });

  it('names the machine when a remote agent has no skills, and shows a notice row', () => {
    const onSelect = vi.fn();
    const view = render(SlashSkillSuggestionList, {
      props: { items: [], emptyLabel: 'No skills on Mac Studio', onSelect },
    });
    expect(screen.getByRole('status').textContent).toContain('No skills on Mac Studio');
    expect(screen.queryByText('No matching skills')).toBeNull();

    view.rerender({ items, notice: 'Update Intent on Mac Studio to see its skills', onSelect });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByRole('note').textContent).toContain(
      'Update Intent on Mac Studio to see its skills',
    );
  });

  it('shows each description inline under a slash-free name', () => {
    render(SlashSkillSuggestionList, { props: { items, onSelect: vi.fn() } });
    const reviewOption = screen.getByRole('option', { name: 'review' });
    expect(reviewOption.querySelector('.slash-skill-name')?.textContent).toBe('review');
    expect(reviewOption.querySelector('.slash-skill-description')?.textContent).toBe(
      'Review a change',
    );
  });

  it('exposes listbox selection and supports wrapping keyboard navigation', async () => {
    const onSelect = vi.fn();
    render(SlashSkillSuggestionList, { props: { items, onSelect } });

    const listbox = screen.getByRole('listbox', { name: 'Skill commands' });
    const options = screen.getAllByRole('option');
    expect(options[0].getAttribute('aria-selected')).toBe('true');
    expect(listbox.getAttribute('aria-activedescendant')).toBe(options[0].id);

    await fireEvent.keyDown(listbox, { key: 'ArrowUp' });
    expect(options[1].getAttribute('aria-selected')).toBe('true');

    await fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith(items[1]);
  });

  it('scrolls the newly selected option into view on arrow keys', async () => {
    const scrolled: Element[] = [];
    const scrollIntoView = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(function (this: HTMLElement) {
        scrolled.push(this);
      });
    try {
      render(SlashSkillSuggestionList, { props: { items, onSelect: vi.fn() } });
      const listbox = screen.getByRole('listbox');
      const options = screen.getAllByRole('option');

      await fireEvent.keyDown(listbox, { key: 'ArrowDown' });
      await vi.waitFor(() => expect(scrolled.at(-1)).toBe(options[1]));
      await fireEvent.keyDown(listbox, { key: 'ArrowDown' });
      await vi.waitFor(() => expect(scrolled.at(-1)).toBe(options[0]));
    } finally {
      scrollIntoView.mockRestore();
    }
  });

  it('supports pointer highlighting and selection without moving focus', async () => {
    const onSelect = vi.fn();
    render(SlashSkillSuggestionList, { props: { items, onSelect } });
    const options = screen.getAllByRole('option');

    await fireEvent.pointerEnter(options[1]);
    expect(options[1].getAttribute('aria-selected')).toBe('true');

    const pointerDownResult = await fireEvent.pointerDown(options[1]);
    expect(pointerDownResult).toBe(false);
    await fireEvent.click(options[1]);
    expect(onSelect).toHaveBeenCalledWith(items[1]);
  });

  it('dismisses on Escape and leaves ordinary keys unhandled', async () => {
    const onDismiss = vi.fn();
    render(SlashSkillSuggestionList, {
      props: { items, onSelect: vi.fn(), onDismiss },
    });
    const listbox = screen.getByRole('listbox');

    expect(await fireEvent.keyDown(listbox, { key: 'a' })).toBe(true);
    expect(await fireEvent.keyDown(listbox, { key: 'Escape' })).toBe(false);
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('resets selection when the available items change', async () => {
    const onSelect = vi.fn();
    const view = render(SlashSkillSuggestionList, { props: { items, onSelect } });
    const listbox = screen.getByRole('listbox');
    await fireEvent.keyDown(listbox, { key: 'ArrowDown' });

    await view.rerender({ items: [items[1]], onSelect });
    expect(screen.getByRole('option').getAttribute('aria-selected')).toBe('true');
  });

  it('keeps result identity stable across filtering and clears hidden active descendants', async () => {
    const onActiveOptionChange = vi.fn();
    const onSelect = vi.fn();
    const view = render(SlashSkillSuggestionList, {
      props: { items, onSelect, onActiveOptionChange },
    });
    const resultId = screen.getByRole('option', { name: 'research' }).id;
    await view.rerender({ items: [items[1]], onSelect, onActiveOptionChange });
    expect(screen.getByRole('option').id).toBe(resultId);
    expect(onActiveOptionChange).toHaveBeenLastCalledWith(resultId);
    await view.rerender({ loading: true, items, onSelect, onActiveOptionChange });
    expect(onActiveOptionChange).toHaveBeenLastCalledWith(undefined);
    view.component.onKeyDown({ event: new KeyboardEvent('keydown', { key: 'Enter' }) });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('retries a failed load without selecting cached skills', async () => {
    const onRetry = vi.fn();
    const onSelect = vi.fn();
    const view = render(SlashSkillSuggestionList, {
      props: { items, error: 'failed', onRetry, onSelect },
    });
    view.component.onKeyDown({ event: new KeyboardEvent('keydown', { key: 'Enter' }) });
    await fireEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(onRetry).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  describe('built-in commands', () => {
    const goal = { name: 'goal', description: 'Pin a goal to this conversation' };

    it('lists the built-in first and selects it with Enter', async () => {
      const onSelect = vi.fn();
      const onSelectCommand = vi.fn();
      render(SlashSkillSuggestionList, {
        props: { commands: [goal], items, onSelect, onSelectCommand },
      });
      const options = screen.getAllByRole('option');
      expect(options.map((option) => option.getAttribute('aria-label'))).toEqual([
        'goal',
        'review',
        'research',
      ]);
      expect(options[0].getAttribute('aria-selected')).toBe('true');

      await fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Enter' });
      expect(onSelectCommand).toHaveBeenCalledWith(goal);
      expect(onSelect).not.toHaveBeenCalled();
    });

    it('keeps the built-in selectable while skills load or fail', async () => {
      const onSelectCommand = vi.fn();
      const view = render(SlashSkillSuggestionList, {
        props: { commands: [goal], loading: true, items, onSelect: vi.fn(), onSelectCommand },
      });
      expect(screen.getAllByRole('option')).toHaveLength(1);
      expect(screen.getByRole('status').textContent).toContain('Loading skills');
      await fireEvent.click(screen.getByRole('option', { name: 'goal' }));
      expect(onSelectCommand).toHaveBeenCalledWith(goal);

      await view.rerender({
        commands: [goal],
        loading: false,
        error: 'boom',
        items,
        onSelect: vi.fn(),
        onSelectCommand,
      });
      expect(screen.getAllByRole('option')).toHaveLength(1);
      expect(screen.getByRole('alert')).toBeTruthy();
    });

    it('shows no empty state when only the built-in matches', () => {
      render(SlashSkillSuggestionList, {
        props: { commands: [goal], items: [], onSelect: vi.fn() },
      });
      expect(screen.getAllByRole('option')).toHaveLength(1);
      expect(screen.queryByText('No matching skills')).toBeNull();
    });
  });
});
