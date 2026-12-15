import { expect, test } from '../../../../../test/ct-test';
import { SHORTCUT_DEFAULTS } from '$lib/utils/shortcut-bindings';
import { shortcutChord } from '../../../../../test/shortcut-chords';
import PanelCloseReopenHarness from './mocks/PanelCloseReopenHarness.svelte';

async function readVisibleWrappers(
  component: Awaited<ReturnType<Parameters<Parameters<typeof test>[1]>[0]['mount']>>,
) {
  return component.evaluate(() => {
    const wrappers = [...document.querySelectorAll<HTMLElement>('.tab-content-wrapper')];
    const visible = wrappers
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => el.dataset.tabId ?? '');
    return {
      total: wrappers.length,
      visible,
    };
  });
}

test('closing stacked tabs past the cache cap and reopening via Mod+Shift+T never blanks the panel', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const closeTab = shortcutChord(SHORTCUT_DEFAULTS['navigation.close-tab'], false).press;
  const reopenTab = shortcutChord(SHORTCUT_DEFAULTS['navigation.reopen-tab'], false).press;

  const component = await mount(PanelCloseReopenHarness, { props: { isMac: false } });
  const state = component.getByTestId('panel-close-reopen-state');

  // Visit all 6 tabs so tab-1 and tab-2 are evicted from the 3-tab inactive cache.
  for (const id of ['tab-2', 'tab-3', 'tab-4', 'tab-5', 'tab-6']) {
    await component.getByTestId(`activate-${id}`).click();
    await expect(state).toHaveAttribute('data-active-tab', id);
    await expect
      .poll(() => readVisibleWrappers(component))
      .toEqual(expect.objectContaining({ visible: [id] }));
  }

  await component.locator('[data-panel-id="p1"]').click({ position: { x: 20, y: 80 } });

  // Close 5 tabs in sequence (down to evicted tab-1).
  for (const expectedActive of ['tab-5', 'tab-4', 'tab-3', 'tab-2', 'tab-1']) {
    await page.keyboard.press(closeTab);
    await expect(state).toHaveAttribute('data-active-tab', expectedActive);
    await expect
      .poll(() => readVisibleWrappers(component))
      .toEqual(expect.objectContaining({ visible: [expectedActive] }));
  }

  // Reopen all 5 closed tabs with Mod+Shift+T; each reopened tab must render visibly.
  for (const expectedTitle of ['Note 2', 'Note 3', 'Note 4', 'Note 5', 'Note 6']) {
    await page.keyboard.press(reopenTab);
    await expect(state).toHaveAttribute('data-active-title', expectedTitle);
    const activeTabId = await state.getAttribute('data-active-tab');
    expect(activeTabId).toBeTruthy();
    await expect
      .poll(() => readVisibleWrappers(component))
      .toEqual(expect.objectContaining({ visible: [activeTabId!] }));
  }
});

test('each block stays reactive after item teardown evaluates a dirty derived', async ({
  mount,
}) => {
  const component = await mount(PanelCloseReopenHarness, { props: { isMac: false } });
  const state = component.getByTestId('panel-close-reopen-state');
  const probe = component.getByTestId('svelte-each-teardown-probe');

  await expect(probe.locator('[data-probe-id="c"]')).toBeVisible();

  await component.getByTestId('probe-close').click();
  await expect(state).toHaveAttribute('data-teardown-reads', '1');
  await expect(probe.locator('[data-probe-id="b"]')).toBeVisible();

  // Trigger a follow-up cache write without teardown (the exact condition that severed
  // the Svelte 5.60.0 each-effect edge before the runtime.js rv-resync patch).
  await component.getByTestId('probe-churn').click();
  await expect(probe.locator('[data-probe-id="b"]')).toBeVisible();

  // Reopen item 'c': the each block must still react and mount 'c' visibly.
  await component.getByTestId('probe-reopen').click();
  await expect(probe.locator('[data-probe-id="c"]')).toBeVisible();
  await expect(probe.locator('[data-testid="teardown-item"][data-item-id="c"]')).toContainText(
    'c:8',
  );
});
