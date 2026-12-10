/**
 * KeyboardShortcutsCheatSheet.svelte Escape handling via the escape-layer
 * stack. Migrated from a `svelte:window` Escape listener; the sheet renders
 * from the real `shortcutsCheatSheet` slice so Escape dispatching
 * `closeCheatSheet()` actually hides it.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/svelte';
import { navigateToSettings } from '$lib/utils/workspace-navigation';

vi.mock('$lib/utils/workspace-navigation', () => ({ navigateToSettings: vi.fn() }));

vi.mock('$lib/client/live/backend-transport', async () =>
  (await import('../../../../test/mocks/backend-transport-fake')).createBackendTransportFake({
    backendRequest: vi.fn(),
    onBackendNotification: vi.fn(() => () => {}),
    onBackendReconnected: vi.fn(() => () => {}),
  }),
);

vi.mock('svelte-fa', async () => {
  const MockFa = (await import('../../ui/__tests__/mocks/Fa.svelte')).default;
  return { default: MockFa, Fa: MockFa };
});

import { store as appStore } from '$store/renderer/store';
import {
  openCheatSheet,
  closeCheatSheet,
} from '$store/renderer/slices/shortcuts-cheatsheet/shortcuts-cheatsheet-slice';
import KeyboardShortcutsCheatSheet from '../KeyboardShortcutsCheatSheet.svelte';
import {
  resetShortcutOverride,
  setShortcutOverride,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';

describe('KeyboardShortcutsCheatSheet Escape handling (escape-layer stack)', () => {
  beforeAll(() => {
    appStore.init();
  });

  afterEach(() => {
    cleanup();
    appStore.dispatch(closeCheatSheet());
    appStore.dispatch(resetShortcutOverride('global.settings'));
  });

  it('shows the effective shortcut after a user override', async () => {
    render(KeyboardShortcutsCheatSheet);
    appStore.dispatch(setShortcutOverride('global.settings', 'alt+p'));
    appStore.dispatch(openCheatSheet('global'));

    await waitFor(() => {
      expect(screen.queryByRole('dialog')?.textContent).toContain('Alt+P');
    });
  });

  it('Escape closes the open cheat sheet', async () => {
    render(KeyboardShortcutsCheatSheet);
    appStore.dispatch(openCheatSheet('global'));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeTruthy();
    });

    await fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeFalsy();
    });
    expect(appStore.state.shortcutsCheatSheet.isOpen).toBe(false);
  });

  it('Configure closes the sheet and opens keyboard shortcut settings', async () => {
    render(KeyboardShortcutsCheatSheet);
    appStore.dispatch(openCheatSheet('chat'));
    await fireEvent.click(await screen.findByRole('button', { name: 'Configure' }));
    expect(navigateToSettings).toHaveBeenCalledWith({ tab: 'input', hash: 'keyboard-shortcuts' });
    expect(appStore.state.shortcutsCheatSheet.isOpen).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('Escape is not consumed while the sheet is closed (no layer registered)', async () => {
    render(KeyboardShortcutsCheatSheet);
    expect(screen.queryByRole('dialog')).toBeFalsy();

    const event = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
  });
});
