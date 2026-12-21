/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FrameBridge } from '$shared/frame-route';
import type { FrameRailSnapshot, MachineRailBackdrop } from '$shared/types/machine-rail';
import { applyLanguagePreference } from '$lib/i18n/locale';

vi.mock('svelte-fa', async () => ({
  default: (await import('$lib/components/ui/__tests__/mocks/Fa.svelte')).default,
}));

import FramePage from './+page.svelte';

function makeBridge(initialRail: FrameRailSnapshot, initialBackdrop: MachineRailBackdrop | null) {
  let backdropListener: ((next: MachineRailBackdrop | null) => void) | null = null;
  let railListener: ((next: FrameRailSnapshot) => void) | null = null;
  const bridge: FrameBridge = {
    getBackdrop: vi.fn(async () => initialBackdrop),
    onBackdrop: vi.fn((cb) => {
      backdropListener = cb;
      return () => {
        backdropListener = null;
      };
    }),
    trustedShell: vi.fn(async () => {
      throw new Error('Unexpected shell request');
    }),
    getBench: vi.fn(async () => null),
    onBench: vi.fn(() => () => {}),
    benchAction: vi.fn(async () => {}),
    getRail: vi.fn(async () => initialRail),
    onRail: vi.fn((cb) => {
      railListener = cb;
      return () => {
        railListener = null;
      };
    }),
    selectMachine: vi.fn(async () => {}),
    reorderMachines: vi.fn(async () => {}),
    openAddMenu: vi.fn(async () => {}),
    openItemMenu: vi.fn(async () => {}),
    setTooltip: vi.fn(async () => {}),
    closePopups: vi.fn(async () => {}),
    focusShown: vi.fn(async () => {}),
    onMenuVisible: () => () => {},
    openApplicationMenu: vi.fn(async () => {}),
  };
  return {
    bridge,
    pushBackdrop: (next: MachineRailBackdrop | null) => backdropListener?.(next),
    pushRail: (next: FrameRailSnapshot) => railListener?.(next),
  };
}

const SAMPLE_RAIL: FrameRailSnapshot = {
  enabled: true,
  shown: true,
  items: [
    {
      id: 'local',
      isLocal: true,
      guest: false,
      label: 'This computer',
      known: true,
      selected: true,
      status: 'connected',
      offline: false,
      degraded: false,
      updatable: false,
      updating: false,
      pending: false,
    },
    {
      id: 'b',
      isLocal: false,
      guest: false,
      label: 'Build box',
      known: true,
      selected: false,
      status: 'connected',
      offline: false,
      degraded: false,
      updatable: true,
      updating: false,
      pending: false,
    },
  ],
};

beforeEach(() => {
  applyLanguagePreference('en');
  document.documentElement.classList.remove('dark', 'light');
  document.documentElement.removeAttribute('style');
});

afterEach(() => {
  cleanup();
  applyLanguagePreference('en');
  delete (window as Window & { frameBridge?: FrameBridge }).frameBridge;
  vi.useRealTimers();
});

it('hydrates rail and backdrop, applies theme and locale, and updates labels when locale changes', async () => {
  const { bridge, pushBackdrop } = makeBridge(SAMPLE_RAIL, {
    background: 'rgb(10, 10, 10)',
    tint: 'transparent',
    reducedMotion: false,
    themeMode: 'dark',
    themeCssVars: { '--custom-accent': '210 50% 50%' },
    locale: 'en',
  });
  (window as Window & { frameBridge?: FrameBridge }).frameBridge = bridge;

  render(FramePage);
  const items = await screen.findAllByTestId('machine-rail-item');
  expect(items).toHaveLength(2);
  expect(document.documentElement.style.getPropertyValue('color-scheme')).toBe('dark');
  expect(document.documentElement.style.getPropertyValue('--custom-accent')).toBe('210 50% 50%');
  expect(items[0].getAttribute('aria-label')).toBe('This computer');

  pushBackdrop({
    background: 'rgb(250, 250, 250)',
    tint: 'transparent',
    reducedMotion: false,
    themeMode: 'light',
    locale: 'fr',
  });
  await waitFor(() => {
    expect(document.documentElement.style.getPropertyValue('color-scheme')).toBe('light');
    expect(document.documentElement.style.getPropertyValue('--custom-accent')).toBe('');
    const refreshed = screen.getAllByTestId('machine-rail-item');
    expect(refreshed[0].getAttribute('aria-label')).not.toBe('This computer');
  });
});

it('lays the modal scrim of the shown machine over the rail, and lifts it when the modal closes', async () => {
  const backdrop: MachineRailBackdrop = {
    background: 'rgb(10, 10, 10)',
    tint: 'transparent',
    reducedMotion: false,
  };
  const { bridge, pushBackdrop } = makeBridge(SAMPLE_RAIL, {
    ...backdrop,
    scrims: ['rgba(0, 0, 0, 0.8)'],
  });
  (window as Window & { frameBridge?: FrameBridge }).frameBridge = bridge;
  const painted = () =>
    screen
      .getAllByTestId('frame-rail-scrim')
      .map((layer) => layer.style.backgroundColor)
      .filter((color) => color !== 'transparent');

  render(FramePage);
  const host = await screen.findByTestId('frame-rail-host');
  // A modal already open when the frame page starts.
  await waitFor(() => expect(painted()).toEqual(['rgba(0, 0, 0, 0.8)']));
  expect(host.contains(screen.getAllByTestId('frame-rail-scrim')[0])).toBe(true);

  pushBackdrop(backdrop);
  await waitFor(() => expect(painted()).toEqual([]));

  // A dialog stacked on a modal dims the page twice, so the rail gets both layers.
  pushBackdrop({ ...backdrop, scrims: ['rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.3)'] });
  await waitFor(() => expect(painted()).toEqual(['rgba(0, 0, 0, 0.4)', 'rgba(0, 0, 0, 0.3)']));

  pushBackdrop({ ...backdrop, scrims: ['rgba(0, 0, 0, 0.4)'] });
  await waitFor(() => expect(painted()).toEqual(['rgba(0, 0, 0, 0.4)']));
});

it('relays hover tooltips, closes popups on empty-rail click and Escape, and ignores Ctrl+click drag', async () => {
  vi.useFakeTimers();
  const { bridge } = makeBridge(SAMPLE_RAIL, null);
  (window as Window & { frameBridge?: FrameBridge }).frameBridge = bridge;

  render(FramePage);
  const items = await screen.findAllByTestId('machine-rail-item');
  const buildEntry = items[1].closest('[data-rail-group="own"]') as HTMLElement;

  // Hovering an item relays a tooltip after the warm-up delay and clears on leave.
  await fireEvent.pointerEnter(buildEntry);
  expect(bridge.setTooltip).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(350);
  expect(bridge.setTooltip).toHaveBeenCalledWith(expect.objectContaining({ label: 'Build box' }));

  await fireEvent.pointerLeave(buildEntry);
  expect(bridge.setTooltip).toHaveBeenLastCalledWith(null);

  // macOS Ctrl+click must not start a drag-reorder or pre-dismiss the context menu.
  await fireEvent.pointerDown(buildEntry, { button: 0, ctrlKey: true, clientY: 100, pointerId: 1 });
  await fireEvent.pointerMove(buildEntry, { buttons: 1, clientY: 160, pointerId: 1 });
  await fireEvent.pointerUp(buildEntry, { pointerId: 1 });
  expect(bridge.reorderMachines).not.toHaveBeenCalled();
  expect(bridge.closePopups).not.toHaveBeenCalled();

  // Clicking empty rail chrome dismisses open popups in the shown view.
  const host = screen.getByTestId('frame-rail-host');
  await fireEvent.pointerDown(host, { button: 0 });
  expect(bridge.closePopups).toHaveBeenCalledTimes(1);

  // Window-level Escape closes popups and returns focus to the shown view.
  await fireEvent.keyDown(window, { key: 'Escape' });
  expect(bridge.closePopups).toHaveBeenCalledTimes(2);
  expect(bridge.focusShown).toHaveBeenCalledTimes(1);
});

it('blocks rail interaction while a window scrim is open and restores it when the scrim closes', async () => {
  const backdrop: MachineRailBackdrop = {
    background: 'rgb(10, 10, 10)',
    tint: 'transparent',
    reducedMotion: false,
  };
  const { bridge, pushBackdrop } = makeBridge(SAMPLE_RAIL, {
    ...backdrop,
    scrims: ['rgba(0, 0, 0, 0.4)'],
  });
  (window as Window & { frameBridge?: FrameBridge }).frameBridge = bridge;

  render(FramePage);
  const items = await screen.findAllByTestId('machine-rail-item');
  const localEntry = items[0].closest('[data-rail-group="own"]') as HTMLElement;
  const buildButton = items[1];
  const addButton = screen.getByTestId('machine-rail-add');
  const stripContainer = buildButton.closest('nav')!.parentElement as HTMLElement;
  const scrimLayer = () => screen.getAllByTestId('frame-rail-scrim')[0];
  await waitFor(() => expect(scrimLayer().hasAttribute('data-open')).toBe(true));
  expect(stripContainer.inert).toBe(true);

  // Clicking a machine, the add button, or opening a context menu must do nothing under a scrim.
  await fireEvent.click(buildButton);
  await fireEvent.click(addButton);
  await fireEvent.contextMenu(buildButton);
  expect(bridge.selectMachine).not.toHaveBeenCalled();
  expect(bridge.openAddMenu).not.toHaveBeenCalled();
  expect(bridge.openItemMenu).not.toHaveBeenCalled();

  // Hovering under a scrim must not relay a tooltip.
  vi.useFakeTimers();
  vi.mocked(bridge.setTooltip).mockClear();
  await fireEvent.pointerEnter(localEntry);
  await vi.advanceTimersByTimeAsync(350);
  expect(bridge.setTooltip).not.toHaveBeenCalled();
  vi.useRealTimers();

  // Pointer down on the dimmed rail keeps focus on the shown view rather than the rail.
  vi.mocked(bridge.closePopups).mockClear();
  vi.mocked(bridge.focusShown).mockClear();
  await fireEvent.pointerDown(scrimLayer(), { button: 0 });
  expect(bridge.focusShown).toHaveBeenCalledTimes(1);
  expect(bridge.closePopups).toHaveBeenCalledTimes(1);
  expect(bridge.selectMachine).not.toHaveBeenCalled();

  // Lifting the scrim restores rail interaction.
  pushBackdrop(backdrop);
  await waitFor(() => expect(scrimLayer().hasAttribute('data-open')).toBe(false));
  expect(stripContainer.inert).toBe(false);

  vi.useFakeTimers();
  await fireEvent.pointerEnter(localEntry);
  await vi.advanceTimersByTimeAsync(350);
  expect(bridge.setTooltip).toHaveBeenCalledWith(
    expect.objectContaining({ label: 'This computer' }),
  );
  vi.useRealTimers();

  // Opening a scrim clears any active hover tooltip and closes rail popups.
  vi.mocked(bridge.setTooltip).mockClear();
  vi.mocked(bridge.closePopups).mockClear();
  pushBackdrop({ ...backdrop, scrims: ['rgba(0, 0, 0, 0.8)'] });
  await waitFor(() => expect(scrimLayer().hasAttribute('data-open')).toBe(true));
  expect(stripContainer.inert).toBe(true);
  expect(bridge.setTooltip).toHaveBeenCalledWith(null);
  expect(bridge.closePopups).toHaveBeenCalledTimes(1);

  // Lifting the scrim again allows clicking a machine to switch.
  pushBackdrop(backdrop);
  await waitFor(() => expect(scrimLayer().hasAttribute('data-open')).toBe(false));
  await fireEvent.click(buildButton);
  expect(bridge.selectMachine).toHaveBeenCalledWith('b');
});
