// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { parseUiComponentMetadata } from '../component-metadata';
import { invalidControlContrastCases } from '../../../../../tests/helpers/invalid-control-contrast';
import Textarea from './textarea.svelte';
import TextareaHarness from './textarea.test-harness.svelte';
import { textareaFixtures } from './textarea.fixtures';
import { textareaMetadata } from './textarea.meta';

afterEach(cleanup);

describe('Textarea', () => {
  it('binds values and preserves labels, descriptions, and errors', async () => {
    const { getByRole, getByTestId } = render(TextareaHarness);
    const textarea = getByRole('textbox', { name: 'Workspace summary' });
    expect(textarea.getAttribute('aria-describedby')).toBe(
      'workspace-summary-description workspace-summary-error',
    );
    await fireEvent.input(textarea, { target: { value: 'A long-running workspace.' } });
    expect(getByTestId('textarea-value').textContent).toBe('A long-running workspace.');
  });

  it('preserves disabled and read-only native states', () => {
    const { getByRole } = render(Textarea, {
      props: { 'aria-label': 'Read-only notes', value: 'Stable', readonly: true },
    });
    const textarea = getByRole('textbox', { name: 'Read-only notes' }) as HTMLTextAreaElement;
    expect(textarea.readOnly).toBe(true);
    expect(textarea.className).toContain('read-only:text-muted-foreground');
  });

  it('keeps default textareas focusable and editable', async () => {
    const { getByRole } = render(Textarea, { props: { 'aria-label': 'Plain notes' } });
    const textarea = getByRole('textbox', { name: 'Plain notes' }) as HTMLTextAreaElement;
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    await fireEvent.input(textarea, { target: { value: 'Edited notes' } });
    textarea.select();
    expect(textarea.selectionEnd - textarea.selectionStart).toBe('Edited notes'.length);
  });

  it('keeps noFocusStyle textareas focusable for their composite owner', () => {
    const { getByRole } = render(Textarea, {
      props: { 'aria-label': 'Composite notes', noFocusStyle: true },
    });
    const textarea = getByRole('textbox', { name: 'Composite notes' });
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
  });

  it('uses a contrast-validated invalid border without an outer ring', () => {
    const { getByRole } = render(TextareaHarness);
    const textarea = getByRole('textbox', { name: 'Workspace summary' });
    expect(textarea.className.split(/\s+/)).toContain('aria-invalid:border-danger');
    expect(textarea.className.split(/\s+/)).not.toContain('aria-invalid:ring-1');
    for (const { label, ratio } of invalidControlContrastCases()) {
      expect(ratio, label).toBeGreaterThanOrEqual(3);
    }
  });

  it('publishes resize, validation, compact, theme, and reduced-motion fixtures', () => {
    expect(() => parseUiComponentMetadata(textareaMetadata)).not.toThrow();
    expect(textareaFixtures[0].states).toEqual(
      expect.arrayContaining(['auto-expand', 'max-height-scroll', 'invalid', 'long-content']),
    );
  });

  it('publishes its resolved compact size', () => {
    const { getByRole } = render(Textarea, {
      props: { 'aria-label': 'Editorial notes', size: 'compact' },
    });
    expect(getByRole('textbox', { name: 'Editorial notes' }).dataset.size).toBe('compact');
  });

  it('supports the autoResize alias and connects error feedback', async () => {
    const { getByRole } = render(Textarea, {
      props: {
        id: 'summary',
        'aria-label': 'Summary',
        autoResize: true,
        minHeight: 40,
        maxHeight: 100,
        error: 'A summary is required',
      },
    });
    const textarea = getByRole('textbox', { name: 'Summary' }) as HTMLTextAreaElement;
    Object.defineProperty(textarea, 'scrollHeight', { configurable: true, value: 72 });
    await fireEvent.input(textarea, { target: { value: 'Two lines' } });
    expect(textarea.style.height).toBe('72px');
    expect(textarea.getAttribute('aria-describedby')).toBe(getByRole('alert').id);
  });

  it('disables manual resizing and hides overflow for auto-resizing inline textareas', () => {
    const { getByRole } = render(Textarea, {
      props: {
        'aria-label': 'Inline auto-resize',
        variant: 'inline',
        autoResize: true,
      },
    });
    const inlineAutoResize = getByRole('textbox', { name: 'Inline auto-resize' });
    const inlineAutoResizeClasses = inlineAutoResize.className.split(/\s+/);
    expect(inlineAutoResize.dataset.variant).toBe('inline');
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- inline auto-resize primitive class contract
    expect(inlineAutoResizeClasses).toEqual(
      expect.arrayContaining(['resize-none', 'overflow-hidden']),
    );
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- inline auto-resize omits default min-height class
    expect(inlineAutoResizeClasses).not.toContain('min-h-20');

    const { getByRole: getExpand } = render(Textarea, {
      props: {
        'aria-label': 'Inline expand-to-fit',
        variant: 'inline',
        doesExpandToFit: true,
      },
    });
    const inlineExpandClasses = getExpand('textbox', {
      name: 'Inline expand-to-fit',
    }).className.split(/\s+/);
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- doesExpandToFit alias shares the auto-resize class contract
    expect(inlineExpandClasses).toEqual(expect.arrayContaining(['resize-none', 'overflow-hidden']));

    const { getByRole: getStaticInline } = render(Textarea, {
      props: {
        'aria-label': 'Inline static',
        variant: 'inline',
      },
    });
    const staticInlineClasses = getStaticInline('textbox', {
      name: 'Inline static',
    }).className.split(/\s+/);
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- static inline textarea leaves resize and overflow unset
    expect(
      staticInlineClasses.some((cls) => cls === 'resize-none' || cls === 'overflow-hidden'),
    ).toBe(false);

    const { getByRole: getOverriddenInline } = render(Textarea, {
      props: {
        'aria-label': 'Inline custom resize',
        variant: 'inline',
        autoResize: true,
        class: 'resize-y',
      },
    });
    const overriddenClasses = getOverriddenInline('textbox', {
      name: 'Inline custom resize',
    }).className.split(/\s+/);
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- merge contract lets caller class override resize-none
    expect(overriddenClasses).toContain('resize-y');
    // eslint-disable-next-line intent/no-class-name-assertions-in-tests -- merge contract drops resize-none when caller passes resize-y
    expect(overriddenClasses).not.toContain('resize-none');
  });
});
