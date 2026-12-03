import { expect, test } from '../../../../test/ct-test';
import Preview from './repo-picker-sources.preview.svelte';

async function openPicker(page: import('@playwright/test').Page) {
  await page.getByRole('button', { name: 'Choose fixture codebase' }).click();
  const picker = page.getByRole('dialog', { name: 'Codebase', exact: true });
  await expect(picker.getByTestId('recent-repositories')).toBeVisible();
  return picker;
}

test('the footer splits folder, GitHub and GitLab sources', async ({ mount, page }, testInfo) => {
  await page.setViewportSize({ width: 900, height: 760 });
  await mount(Preview, { props: { scenario: 'regular' } });
  const picker = await openPicker(page);
  await expect(picker.getByRole('button', { name: 'Add codebase', exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Add GitHub repo', exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Add GitLab repo', exact: true })).toBeVisible();
  await expect(picker.locator('[data-recent-repo-row]')).toHaveCount(6);
  await testInfo.attach('footer-regular', {
    body: await page.screenshot({ path: testInfo.outputPath('footer-regular.png') }),
    contentType: 'image/png',
  });

  await picker.getByRole('button', { name: 'Add codebase', exact: true }).click();
  await expect(picker.getByRole('tab')).toHaveText(['Existing folder', 'New']);
  await picker.getByRole('button', { name: 'Go back' }).click();

  await picker.getByRole('button', { name: 'Add GitHub repo', exact: true }).click();
  await expect(picker.getByRole('heading', { name: 'Add GitHub repo' })).toBeVisible();
  await expect(picker.getByRole('combobox')).toBeFocused();
  // Without `repoCreate` the daemon cannot create, so Clone is the only form.
  await expect(picker.getByRole('tab')).toHaveCount(0);
  await testInfo.attach('github-clone-only', {
    body: await page.screenshot({ path: testInfo.outputPath('github-clone-only.png') }),
    contentType: 'image/png',
  });
});

for (const theme of ['light', 'dark'] as const) {
  test(`Create checks the name and selects the new GitHub repository (${theme})`, async ({
    mount,
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: 900, height: 760 });
    await mount(Preview, { props: { scenario: 'create' } });
    if (theme === 'dark') await page.evaluate(() => document.documentElement.classList.add('dark'));
    const picker = await openPicker(page);
    await picker.getByRole('button', { name: 'Add GitHub repo', exact: true }).click();
    await expect(picker.getByRole('tab')).toHaveText(['Clone', 'Create']);
    await picker.getByRole('tab', { name: 'Create', exact: true }).click();

    const owner = picker.getByRole('button', { name: 'Owner' });
    await expect(owner).toContainText('fixture-owner');
    const name = picker.getByRole('textbox', { name: 'Repository name' });
    const submit = picker.getByTestId('repo-create-submit');

    await name.fill('app');
    await expect(picker.getByText('fixture-owner/app already exists')).toBeVisible();
    await expect(submit).toBeDisabled();
    await testInfo.attach(`create-taken-${theme}`, {
      body: await page.screenshot({ path: testInfo.outputPath(`create-taken-${theme}.png`) }),
      contentType: 'image/png',
    });

    await name.fill('bad name/');
    await expect(name).toHaveValue('bad-name/');
    await expect(
      picker.getByText('Use letters, numbers, dots, dashes or underscores'),
    ).toBeVisible();
    await expect(submit).toBeDisabled();

    await owner.click();
    await page.getByRole('menuitemradio', { name: 'fixture-org', exact: true }).click();
    await expect(owner).toContainText('fixture-org');
    await name.fill('fresh-app');
    await expect(picker.getByText('Name is available')).toBeVisible();
    await picker.getByRole('switch', { name: 'Private' }).click();
    await expect(submit).toBeEnabled();
    await testInfo.attach(`create-available-${theme}`, {
      body: await page.screenshot({ path: testInfo.outputPath(`create-available-${theme}.png`) }),
      contentType: 'image/png',
    });

    await submit.click();
    await expect(picker).toBeHidden();
    await expect(page.getByTestId('repo-create-calls')).toHaveText(
      JSON.stringify([
        {
          method: 'github.repos.create',
          params: { owner: 'fixture-org', name: 'fresh-app', private: false },
        },
      ]),
    );
    const selection = JSON.parse((await page.getByTestId('repo-selection').textContent())!);
    expect(selection).toMatchObject({
      type: 'github',
      path: 'fixture-org/fresh-app',
      githubUrl: 'https://github.com/fixture-org/fresh-app',
    });
    await testInfo.attach(`create-result-${theme}.json`, {
      body: JSON.stringify({
        calls: JSON.parse((await page.getByTestId('repo-create-calls').textContent())!),
        selection,
      }),
      contentType: 'application/json',
    });
  });
}

test('an orchestrator offers forge sources only and lists no local folders', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 760 });
  await mount(Preview, { props: { scenario: 'orchestrator' } });
  const picker = await openPicker(page);
  await expect(picker.getByRole('button', { name: 'Add codebase', exact: true })).toHaveCount(0);
  await expect(picker.getByRole('button', { name: 'Add GitHub repo', exact: true })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Add GitLab repo', exact: true })).toBeVisible();
  // The fixture lists three local folders and three GitHub repositories.
  await expect(picker.locator('[data-recent-repo-row]')).toHaveCount(3);
  await testInfo.attach('footer-orchestrator', {
    body: await page.screenshot({ path: testInfo.outputPath('footer-orchestrator.png') }),
    contentType: 'image/png',
  });
  await picker.getByRole('button', { name: 'Add GitHub repo', exact: true }).click();
  await expect(picker.getByRole('tab')).toHaveText(['Clone', 'Create']);
});
