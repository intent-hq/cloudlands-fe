import { expect, test } from '../../../../test/ct-test';
import Harness from './NewSpaceNavigationHarness.svelte';

test('New Workspace closes itself when a link inside it opens Settings', async ({
  mount,
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 760 });
  await mount(Harness);
  await page.getByRole('button', { name: 'Open workspace form' }).click();
  const dialog = page.getByRole('dialog', { name: 'New Workspace', exact: true });
  await expect(dialog).toBeVisible();

  await dialog.getByRole('button', { name: 'Choose fixture repository' }).click();
  await page
    .getByRole('button', { name: 'Connect GitHub or GitLab to clone a repository', exact: true })
    .click();

  await expect
    .poll(() => page.evaluate(() => location.pathname + location.search + location.hash))
    .toBe('/settings?tab=connections#integrations');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('workspace-close-count')).toHaveText('1');
  await testInfo.attach('new-workspace-closed-after-connect-to-clone', {
    body: await page.screenshot({ path: testInfo.outputPath('closed-after-connect.png') }),
    contentType: 'image/png',
  });
});
