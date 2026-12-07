import { expect, test } from '../../test/ct-test';
import StorageSettingsPreview from './storage-settings.preview.svelte';

test('shows workspace names and targeted git repositories on cleanup items and supports repo filtering', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1000, height: 1200 });
  await mount(StorageSettingsPreview, {
    hooksConfig: { previewScene: { scene: 'storage-settings', state: 'default' } },
  });

  const root = page.getByTestId('storage-settings-preview');
  const candidatesCard = root.locator('div.rounded-xl', {
    hasText: 'Prioritized cleanup candidates',
  });

  // Workspace name and targeted git repository render cleanly for retired/script/agent/build rows.
  await expect(root.getByText('Retired Demo', { exact: true })).toBeVisible();
  await expect(root.getByText('acme/retired-svc', { exact: true })).toBeVisible();
  await expect(root.getByText('acme/orphan-app', { exact: true })).toBeVisible();
  await expect(
    root.getByText('organization-platform/engineering/customer-billing-service', { exact: true }),
  ).toBeVisible();

  // Plain-folder workspace shows its workspace name without a git repository.
  await expect(root.getByText('Scratch notes', { exact: true })).toBeVisible();
  await expect(root.getByText('Q4 architecture notes', { exact: true })).toBeVisible();

  // Capture dark and light renders for visual review.
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await candidatesCard.scrollIntoViewIfNeeded();
  await candidatesCard.screenshot({ path: testInfo.outputPath('candidates-dark.png') });

  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await candidatesCard.screenshot({ path: testInfo.outputPath('candidates-light.png') });

  // Filtering by repository name narrows to matching rows.
  const search = root.getByPlaceholder('Filter workspaces, repos, or paths');
  await search.fill('acme/orphan-app');
  await expect(root.getByText('orphan-disk-ws', { exact: true })).toBeVisible();
  await expect(root.getByText('Retired Demo', { exact: true })).toHaveCount(0);

  // Filtering by workspace name shows its script logs and repository.
  await search.fill('Retired Demo');
  await expect(root.getByText('Retired Demo', { exact: true })).toBeVisible();
  await expect(root.getByText('acme/retired-svc', { exact: true })).toBeVisible();

  // Single-item delete confirmation names both the workspace and targeted repository.
  await root.getByRole('button', { name: /Delete Script logs · Retired Demo/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Retired Demo');
  await expect(dialog).toContainText('acme/retired-svc');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
});

test('fits narrow layouts without horizontal overflow', async ({ mount, page }, testInfo) => {
  await page.setViewportSize({ width: 460, height: 1100 });
  await mount(StorageSettingsPreview, {
    hooksConfig: { previewScene: { scene: 'storage-settings', state: 'narrow' } },
  });

  const root = page.getByTestId('storage-settings-preview');
  const candidatesCard = root.locator('div.rounded-xl', {
    hasText: 'Prioritized cleanup candidates',
  });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await candidatesCard.scrollIntoViewIfNeeded();
  await candidatesCard.screenshot({ path: testInfo.outputPath('candidates-narrow-dark.png') });

  const hasHorizontalOverflow = await candidatesCard.evaluate(
    (el) => el.scrollWidth > el.clientWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
});
