import { expect, test } from '../../test/ct-test';
import { expectDismissibleLayerArmed } from '../../test/dismissible-layer';
import SessionImportTabPreview from './session-import-tab.preview.svelte';

test('the Import a session controls keep the codebase picker open; an outside click closes it', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mount(SessionImportTabPreview, {
    hooksConfig: { previewScene: { scene: 'session-import-tab', state: 'selector-open' } },
  });
  const picker = page.getByRole('dialog');
  // Reach Sessions from the codebase list, as a user does: the session list's layer
  // then opens above the picker's own and handles the outside interactions.
  await picker.getByRole('button', { name: 'Go back' }).click();
  await picker.getByTestId('repo-form-import-session').click();
  const claudeRow = picker.getByRole('option', { name: /Cloudflare account installation/ });
  const codexRow = picker.getByRole('option', { name: /Migrate the billing webhooks/ });
  await expect(claudeRow).toBeVisible();
  await expect(codexRow).toBeVisible();

  // Armed, the list's layer sees the filter clicks as outside interactions.
  const filter = picker.getByRole('combobox', { name: 'Filter sessions by provider' });
  await expectDismissibleLayerArmed(claudeRow);
  await filter.click();
  await page.getByRole('option', { name: 'Codex', exact: true }).click();
  await expect(picker).toBeVisible();
  await expect(filter).toHaveText(/Codex/);
  await expect(codexRow).toBeVisible();
  await expect(claudeRow).toHaveCount(0);

  // Escape closes only the provider menu, not the picker.
  await expectDismissibleLayerArmed(codexRow);
  await filter.click();
  const allOption = page.getByRole('option', { name: 'All', exact: true });
  await expect(allOption).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(allOption).toHaveCount(0);
  await expect(picker).toBeVisible();
  await expect(filter).toBeFocused();

  await filter.click();
  await allOption.click();
  await expect(picker).toBeVisible();
  await expect(claudeRow).toBeVisible();

  await expectDismissibleLayerArmed(claudeRow);
  await picker.getByTestId('import-session-refresh').click();
  await expect(picker).toBeVisible();
  await expect(picker.getByTestId('import-session-tab')).toBeVisible();

  // The step has no folder tabs; the picker's own Back acts instead of closing it.
  await expect(picker.getByRole('tab')).toHaveCount(0);
  await expectDismissibleLayerArmed(claudeRow);
  await picker.getByRole('button', { name: 'Go back' }).click();
  await expect(picker.getByTestId('repo-form-import-session')).toBeVisible();

  // A click outside the picker still closes it.
  await picker.getByTestId('repo-form-import-session').click();
  await expect(claudeRow).toBeVisible();
  await expectDismissibleLayerArmed(claudeRow);
  await page.mouse.click(1260, 880);
  await expect(picker).toHaveCount(0);
});
