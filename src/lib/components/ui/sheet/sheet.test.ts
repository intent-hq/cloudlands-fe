import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { m } from '$shared/paraglide/messages.js';
import ImageLightbox from '$lib/components/ui/ImageLightbox.svelte';
import { windowScrimColors } from '$lib/utils/window-scrim';
import SheetHarness from './SheetHarness.svelte';
import { sheetMetadata } from './sheet.meta';

afterEach(cleanup);

describe('Sheet', () => {
  it('publishes validated state-matrix metadata', () => {
    expect(sheetMetadata.owner).toBe('007-B4');
    expect(sheetMetadata.fixtures[0]?.states).toEqual(
      expect.arrayContaining(['closed', 'open', 'disabled-close']),
    );
  });

  it('provides labelled semantics, nested interaction, focus restoration, and dismissal', async () => {
    render(SheetHarness);
    const trigger = screen.getByRole('button', { name: 'Open sheet' });
    trigger.focus();
    await fireEvent.click(trigger);

    const sheet = screen.getByRole('dialog', { name: 'Canonical sheet' });
    expect(document.getElementById(sheet.getAttribute('aria-describedby')!)?.textContent).toBe(
      'Sheet behavior fixture',
    );
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));
    expect(
      sheet
        .querySelector('[data-slot="sheet-body"]')
        ?.contains(screen.getByRole('textbox', { name: 'Sheet field' })),
    ).toBe(true);
    await fireEvent.click(screen.getByRole('button', { name: 'Nested sheet action' }));
    expect(screen.getByRole('dialog')).toBeTruthy();

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('is a window scrim while open, and stops as soon as it starts closing', async () => {
    render(SheetHarness);
    expect(windowScrimColors()).toHaveLength(0);

    await fireEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
    const sheet = screen.getByRole('dialog');
    await waitFor(() => expect(windowScrimColors()).toHaveLength(1));

    await fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(windowScrimColors()).toHaveLength(0));
    await waitFor(() => expect(sheet.isConnected).toBe(false));
  });

  it('supports outside dismissal, a disabled close control, and reduced motion', async () => {
    const { unmount } = render(SheetHarness);
    await fireEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
    const overlay = document.querySelector('[data-slot="sheet-overlay"]')!;
    await waitFor(() =>
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await fireEvent.pointerDown(overlay, {
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerType: 'mouse',
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    unmount();

    render(SheetHarness, { props: { closeDisabled: true } });
    await fireEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
    const close = screen.getByRole('button', { name: m.ui_sheet_close_label() });
    expect((close as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.click(close);
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('dialog').className).toContain('motion-reduce:animate-none');
    expect(document.querySelector('[data-slot="sheet-overlay"]')?.className).toContain(
      'motion-reduce:animate-none',
    );
    await fireEvent.keyDown(close, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a destructive confirmation action open until explicit dismissal', async () => {
    render(SheetHarness);
    await fireEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
    const action = screen.getByRole('button', { name: 'Delete item' });
    expect(action.dataset.slot).toBe('button');
    await fireEvent.click(action);
    expect(screen.getByLabelText('Sheet destructive count').textContent).toBe('1');
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('ignores interactions inside a lightbox stacked above the sheet', async () => {
    render(SheetHarness);
    await fireEvent.click(screen.getByRole('button', { name: 'Open sheet' }));
    const sheet = screen.getByRole('dialog', { name: 'Canonical sheet' });
    await waitFor(() => expect(sheet.contains(document.activeElement)).toBe(true));

    const lightboxOnClose = vi.fn();
    render(ImageLightbox, {
      props: {
        open: true,
        imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
        imageName: 'test.png',
        onClose: lightboxOnClose,
      },
    });
    const backdrop = await screen.findByRole('dialog', { name: /image preview/i });
    // Let the dismissible layer's 10ms interact-outside debounce settle
    await new Promise((resolve) => setTimeout(resolve, 30));

    await fireEvent.pointerDown(backdrop, {
      button: 0,
      clientX: 10,
      clientY: 10,
      pointerType: 'mouse',
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The pointerdown inside the lightbox must not dismiss the sheet
    expect(screen.getByRole('dialog', { name: 'Canonical sheet' })).toBeTruthy();

    await fireEvent.click(backdrop, { button: 0, clientX: 10, clientY: 10 });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /image preview/i })).toBeNull();
    });
    expect(lightboxOnClose).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Canonical sheet' })).toBeTruthy();
  });
});
