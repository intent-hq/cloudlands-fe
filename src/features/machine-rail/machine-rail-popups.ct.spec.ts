import { expect, test } from '../../test/ct-test';
import Harness from './MachineRailPopupsHarness.svelte';

test('programmatically opened rail menus focus without showing a focus-visible outline', async ({
  mount,
  page,
}, testInfo) => {
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const component = await mount(Harness, {
    props: { command: { kind: 'item-menu', id: 'remote-b', y: 96 } },
  });

  // Programmatic open with no pointer interaction in this WebContents matches the
  // cross-view `/frame` -> machine-view menu flow, where Chromium treats `.focus()`
  // as `:focus-visible`. The container must remain focused for Escape/arrow keys
  // without painting a focus ring around the menu border.
  const itemMenu = page.getByTestId('machine-rail-item-menu');
  await expect(itemMenu).toBeVisible();
  await expect(itemMenu).toBeFocused();
  await expect(itemMenu).toHaveCSS('outline-style', 'none');
  await expect(itemMenu).toHaveCSS('outline-width', '0px');
  await testInfo.attach('rail-item-menu-no-focus-ring', {
    body: await page.screenshot({ path: testInfo.outputPath('rail-item-menu-no-focus-ring.png') }),
    contentType: 'image/png',
  });
  await page.keyboard.press('Escape');
  await expect(itemMenu).toHaveCount(0);

  await component.update({ props: { command: { kind: 'add-menu', y: 144 } } });
  const addMenu = page.getByTestId('machine-rail-add-menu');
  await expect(addMenu).toBeVisible();
  await expect(addMenu).toBeFocused();
  await expect(addMenu).toHaveCSS('outline-style', 'none');
  await expect(addMenu).toHaveCSS('outline-width', '0px');
  await page.keyboard.press('Escape');
  await expect(addMenu).toHaveCount(0);

  await component.update({ props: { command: { kind: 'item-menu', id: 'local', y: 48 } } });
  const statusMenu = page.getByRole('menu');
  await expect(statusMenu).toBeVisible();
  await expect(statusMenu).toBeFocused();
  await expect(statusMenu).toHaveCSS('outline-style', 'none');
  await expect(statusMenu).toHaveCSS('outline-width', '0px');
  await page.keyboard.press('Escape');
  await expect(statusMenu).toHaveCount(0);
});
