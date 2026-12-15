/**
 * @vitest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { store as appStore } from '$store/renderer/store';
import {
  resetShortcutOverride,
  setForceSendSteers,
  setSteerByDefault,
  setShortcutOverride,
} from '$store/renderer/slices/user-preferences/user-preferences-slice';
import { selectForceSendSteers } from '$store/renderer/slices/user-preferences/user-preferences-selectors';
import { formatShortcut } from '$lib/utils/shortcuts';
import ForceSendSteersSettings from './ForceSendSteersSettings.svelte';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

describe('ForceSendSteersSettings', () => {
  beforeAll(() => appStore.init());
  afterEach(() => {
    appStore.dispatch(resetShortcutOverride('chat.force-send'));
    appStore.dispatch(setForceSendSteers(false));
    appStore.dispatch(setSteerByDefault(true));
  });

  it('names the rebound force-send shortcut and turns steering on', async () => {
    appStore.dispatch(setShortcutOverride('chat.force-send', 'alt+shift+enter'));
    render(ForceSendSteersSettings);
    const primary = screen.getByRole('switch');
    expect(primary.getAttribute('aria-checked')).toBe('true');
    await fireEvent.click(primary);
    const toggle = await screen.findByRole('switch', {
      name: new RegExp(escape(formatShortcut('alt+shift+enter'))),
    });
    expect(selectForceSendSteers.select(appStore.state)).toBe(false);
    await fireEvent.click(toggle);
    await waitFor(() => expect(selectForceSendSteers.select(appStore.state)).toBe(true));
  });
});
