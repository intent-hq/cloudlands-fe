import { expect, test } from '../../../../../test/ct-test';
import ModelPickerGeometryHost from './ModelPickerGeometryHost.svelte';

for (const placement of ['settings', 'composer', 'modal'] as const) {
  test(`chooses model then effort without reopening in ${placement}`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mount(ModelPickerGeometryHost, { props: { placement } });
    const trigger = page.getByTestId('model-picker-host').getByRole('button').first();
    await trigger.click();
    const search = page.getByRole('searchbox');
    if (placement === 'composer') {
      await search.fill('Model 2');
      await search.press('Enter');
      await expect(search).toBeFocused();
    } else {
      await page.getByRole('option', { name: 'Model 2', exact: true }).click();
    }
    await expect(page.getByTestId('selection')).toContainText('"model":"model-2"');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    const effort = page.getByTestId('effort-picker-trigger');
    if (placement === 'composer') {
      await search.press('Tab');
      await expect(page.getByRole('button', { name: 'Clear search' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('model-provider-refresh-button')).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByRole('option', { name: 'Model 2', exact: true })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(effort).toBeFocused();
      await effort.press('Enter');
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
    } else {
      await effort.click();
      await page
        .locator('[data-slot="select-content"]')
        .getByRole('option', { name: 'Max', exact: true })
        .click();
    }
    await expect(page.getByTestId('selection')).toHaveText(
      JSON.stringify({ model: 'model-2', effort: 'max', changes: 1 }),
    );
    await expect(effort).toBeFocused();
    await testInfo.attach(`model-and-effort-${placement}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await effort.press('Enter');
    await page.keyboard.press('Escape');
    await expect(effort).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    if (placement === 'modal') await expect(page.getByRole('dialog')).toBeVisible();
    await trigger.click();
    await search.click();
    if (placement === 'modal') await page.getByRole('heading', { name: 'Model settings' }).click();
    // eslint-disable-next-line intent/no-unarmed-outside-click-in-ct -- the model popup is the custom ui/dropdown, which handles outside clicks itself; not a bits-ui layer
    else await page.mouse.click(700, 400);
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    if (placement === 'modal') await expect(page.getByRole('dialog')).toBeVisible();
  });
}

test('mid-conversation model switch closes the composer picker and stacks the confirm modal above dropdown portals', async ({
  mount,
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 900, height: 700 });
  await mount(ModelPickerGeometryHost, {
    props: { placement: 'composer', confirmSwitch: true },
  });

  const trigger = page.getByTestId('model-picker-host').getByRole('button').first();
  const panel = page.locator('.model-picker-panel');
  await trigger.click();
  await expect(panel).toBeVisible();

  const portalZ = await page
    .locator('.portal-container')
    .evaluate((el) => Number.parseInt(getComputedStyle(el).zIndex, 10));

  await page.getByRole('option', { name: 'Model 2', exact: true }).click();
  await expect(panel).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  const dialog = page.getByRole('dialog', { name: 'Switch model?' });
  await expect(dialog).toBeVisible();

  const dialogZ = await dialog.evaluate((el) => Number.parseInt(getComputedStyle(el).zIndex, 10));
  expect(portalZ).toBeLessThan(dialogZ);

  const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
  const confirm = dialog.getByRole('button', { name: 'Switch model', exact: true });
  await expect(confirm).toBeFocused();
  for (const button of [cancel, confirm]) {
    const hittable = await button.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      return hit !== null && el.contains(hit);
    });
    expect(hittable).toBe(true);
  }

  await testInfo.attach('switch-confirm-unobstructed', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await cancel.click();
  await expect(dialog).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('selection')).toContainText('"model":"reasoning-model"');

  await trigger.click();
  const search = page.getByRole('searchbox');
  await search.fill('Model 2');
  await search.press('Enter');
  await expect(panel).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByTestId('selection')).toContainText('"model":"model-2"');
});
