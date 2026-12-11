import { expect, test } from '../../../../test/ct-test';
import Harness from './mocks/AgentPanelMenuHarness.svelte';

test('production compact chat menu shows only per-agent settings and restores keyboard focus', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 420, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(Harness, {
    hooksConfig: { mockIpc: { 'workspace:get-root': null } },
  });
  const trigger = component
    .locator('[data-panel-tabless-header]')
    .getByTestId('panel-actions-trigger');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const root = page.locator('[data-slot="menu-content"]');
  await expect(root).toBeVisible();
  await testInfo.attach('agent-root-menu', {
    body: await root.screenshot(),
    contentType: 'image/png',
  });
  await expect(root.getByRole('menuitem', { name: /^Font\b/i })).toHaveCount(0);
  await expect(root.getByRole('menuitemcheckbox', { name: 'Full width' })).toHaveCount(0);
  await expect(root.getByRole('menuitemcheckbox', { name: 'Chat aurora' })).toHaveCount(0);

  const settingsSection = root.locator('[data-panel-actions-section="settings"]');
  await expect(settingsSection).toBeVisible();
  const askSwitch = settingsSection.getByRole('menuitemcheckbox', {
    name: 'Ask before using tools',
  });
  const notificationsSwitch = settingsSection.getByRole('menuitemcheckbox', {
    name: 'Notifications',
  });
  await expect(askSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(notificationsSwitch).toHaveAttribute('aria-checked', 'true');

  await askSwitch.focus();
  await expect(askSwitch).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(root).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('production compact chat menu omits the Settings section when no per-agent settings apply', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 420, height: 640 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(Harness, {
    props: { withSession: false },
    hooksConfig: { mockIpc: { 'workspace:get-root': null } },
  });
  const trigger = component
    .locator('[data-panel-tabless-header]')
    .getByTestId('panel-actions-trigger');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const root = page.locator('[data-slot="menu-content"]');
  await expect(root).toBeVisible();
  await expect(root.locator('[data-panel-actions-section="settings"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});
