import type { Locator } from '@playwright/test';
import { expect, test } from '../../../../test/ct-test';
import DropdownInDialogHarness from './DropdownInDialogHarness.svelte';

/** True when the option's centre is painted by the option itself, not clipped or covered. */
async function isHittable(option: Locator) {
  return option.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit !== null && element.contains(hit);
  });
}

// Regression: a dialog-portalled Dropdown (ModelPicker with modalAware in the
// Replace Agent dialog) sits in a `.portal-container`, which the FormDialog
// overflow rule did not match, so the dialog clipped the menu.
test('a dialog-portalled Dropdown menu extends past a short FormDialog', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 900, height: 800 });
  await mount(DropdownInDialogHarness);

  await page.getByRole('button', { name: 'Pick a model' }).click();
  const options = page.getByRole('option');
  await expect(options).toHaveCount(8);
  for (const option of await options.all()) {
    await expect.poll(() => isHittable(option)).toBe(true);
  }

  await page.getByRole('option', { name: 'Model 8' }).click();
  await expect(page.getByTestId('dropdown-in-dialog-value')).toHaveText('model-8');
  await expect(page.getByRole('dialog')).toBeVisible();
});
