import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { tick } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const transitionMocks = vi.hoisted(() => ({
  fade: vi.fn(() => ({ duration: 0, css: () => '' })),
}));

vi.mock('svelte/transition', () => ({ fade: transitionMocks.fade }));

import { windowScrimColors } from '$lib/utils/window-scrim';
import MediaLightboxHarness from './MediaLightbox.test-harness.svelte';

describe('MediaLightbox', () => {
  beforeEach(() => {
    transitionMocks.fade.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('mounts the dialog in a body portal', async () => {
    const { container } = render(MediaLightboxHarness, { props: { initialOpen: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Media preview' });

    expect(document.body.contains(dialog)).toBe(true);
    expect(container.contains(dialog)).toBe(false);
  });

  it('closes on Escape and returns focus to the opener', async () => {
    render(MediaLightboxHarness);
    const trigger = screen.getByRole('button', { name: 'Open media' });
    const focusSpy = vi.spyOn(trigger, 'focus');
    trigger.focus();
    focusSpy.mockClear();
    await fireEvent.click(trigger);
    await screen.findByRole('dialog', { name: 'Media preview' });

    await fireEvent.keyDown(window, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Media preview' })).toBeNull());
    expect(focusSpy).toHaveBeenCalledWith({ preventScroll: true });
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    { detail: 1, closes: true },
    { detail: 0, closes: true },
    { detail: 2, closes: false },
  ])('backdrop click with detail $detail closes: $closes', async ({ detail, closes }) => {
    render(MediaLightboxHarness, { props: { initialOpen: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Media preview' });

    await fireEvent.click(dialog, { detail });

    if (closes) {
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: 'Media preview' })).toBeNull(),
      );
    } else {
      expect(screen.getByRole('dialog', { name: 'Media preview' })).toBeTruthy();
    }
  });

  it('is a window scrim while open, and stops when it closes', async () => {
    render(MediaLightboxHarness);
    expect(windowScrimColors()).toHaveLength(0);

    await fireEvent.click(screen.getByRole('button', { name: 'Open media' }));
    await screen.findByRole('dialog', { name: 'Media preview' });
    await waitFor(() => expect(windowScrimColors()).toHaveLength(1));

    await fireEvent.keyDown(window, { key: 'Escape' });
    expect(windowScrimColors()).toHaveLength(0);
  });

  it('stays open when Escape only leaves element full screen', async () => {
    render(MediaLightboxHarness, { props: { initialOpen: true } });
    const dialog = await screen.findByRole('dialog', { name: 'Media preview' });
    let fullscreenElement: Element | null = document.body;
    Object.defineProperty(document, 'fullscreenElement', {
      configurable: true,
      get: () => fullscreenElement,
    });
    onTestFinished(() => {
      delete (document as { fullscreenElement?: Element | null }).fullscreenElement;
    });

    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    window.dispatchEvent(escape);
    expect(escape.defaultPrevented).toBe(true);
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole('dialog', { name: 'Media preview' })).toBe(dialog);

    fullscreenElement = null;
    await fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Media preview' })).toBeNull());
  });

  it('uses no fade duration when reduced motion is preferred', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);

    render(MediaLightboxHarness, { props: { initialOpen: true } });
    await screen.findByRole('dialog', { name: 'Media preview' });

    expect(transitionMocks.fade).not.toHaveBeenCalled();
  });

  it('uses the standard fade when matchMedia returns no value', async () => {
    vi.spyOn(window, 'matchMedia').mockReturnValue(undefined as unknown as MediaQueryList);

    render(MediaLightboxHarness, { props: { initialOpen: true } });
    await screen.findByRole('dialog', { name: 'Media preview' });

    expect(transitionMocks.fade).toHaveBeenCalledWith(
      expect.any(HTMLElement),
      expect.objectContaining({ duration: 160 }),
    );
  });
});
