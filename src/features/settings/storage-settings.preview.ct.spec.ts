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
  const candidatesCard = root.locator('div.rounded-xl', { hasText: 'Cleanup candidates' });
  await root.getByRole('button', { name: 'Cleanup candidates' }).click();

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
  const candidatesCard = root.locator('div.rounded-xl', { hasText: 'Cleanup candidates' });
  await root.getByRole('button', { name: 'Cleanup candidates' }).click();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await candidatesCard.scrollIntoViewIfNeeded();
  await candidatesCard.screenshot({ path: testInfo.outputPath('candidates-narrow-dark.png') });

  const hasHorizontalOverflow = await candidatesCard.evaluate(
    (el) => el.scrollWidth > el.clientWidth + 1,
  );
  expect(hasHorizontalOverflow).toBe(false);
});

test('select-all selects only the shown rows and Delete selected acts on exactly those', async ({
  mount,
  page,
}) => {
  await page.setViewportSize({ width: 1000, height: 1200 });
  await mount(StorageSettingsPreview, {
    hooksConfig: { previewScene: { scene: 'storage-settings', state: 'default' } },
  });

  const root = page.getByTestId('storage-settings-preview');
  await root.getByRole('button', { name: 'Cleanup candidates' }).click();
  const selectAll = root.getByRole('checkbox', { name: 'Select all shown items' });
  const rowCheckboxes = root.getByRole('checkbox', { name: /^Select (?!all shown)/ });
  const deleteSelected = root.getByRole('button', { name: /^Delete \d+ \(/ });
  const search = root.getByPlaceholder('Filter workspaces, repos, or paths');

  await expect(selectAll).toHaveAttribute('aria-checked', 'false');
  await expect(deleteSelected).toHaveCount(0);

  // Search narrows to two rows; select-all ticks exactly those.
  await search.fill('Fix OAuth');
  await expect(rowCheckboxes).toHaveCount(2);
  await selectAll.click();
  await expect(selectAll).toHaveAttribute('aria-checked', 'true');
  for (const box of await rowCheckboxes.all()) {
    await expect(box).toHaveAttribute('aria-checked', 'true');
  }
  await expect(deleteSelected).toHaveAccessibleName(/^Delete 2 \(/);

  // Clearing the search keeps the two picks; the rest stay unselected.
  await search.fill('');
  await expect(rowCheckboxes).toHaveCount(9);
  await expect(selectAll).toHaveAttribute('aria-checked', 'mixed');
  await expect(rowCheckboxes.and(page.locator('[aria-checked="true"]'))).toHaveCount(2);
  await expect(deleteSelected).toHaveAccessibleName(/^Delete 2 \(/);

  // A category that hides every picked row shows nothing selected and no delete action.
  await root.getByRole('button', { name: /^Archived workspace/ }).click();
  await expect(rowCheckboxes).toHaveCount(2);
  await expect(selectAll).toHaveAttribute('aria-checked', 'false');
  await expect(deleteSelected).toHaveCount(0);

  // Mixed selection: one more row, then select-all fills the rest of the shown rows.
  await rowCheckboxes.first().click();
  await expect(selectAll).toHaveAttribute('aria-checked', 'mixed');
  await selectAll.click();
  await expect(selectAll).toHaveAttribute('aria-checked', 'true');
  await expect(deleteSelected).toHaveAccessibleName(/^Delete 2 \(/);

  // The confirm dialog deletes the shown selection only, not the hidden search picks.
  await deleteSelected.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /^Delete 2 / })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);

  // Clicking a fully checked select-all clears the shown rows.
  await selectAll.click();
  await expect(selectAll).toHaveAttribute('aria-checked', 'false');
  await expect(deleteSelected).toHaveCount(0);
});
