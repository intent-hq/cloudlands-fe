import { expect, test } from '../../../../test/ct-test';
import Harness from './linear-link-hover.test-harness.svelte';

test('clicking a Linear issue link opens LinkActionMenu and starts a workspace with Linear prefill', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(Harness);

  await component.getByTestId('linear-issue-link').click();

  const menu = page.getByRole('menu');
  await expect(menu).toBeVisible();
  const startItem = menu.getByRole('menuitem', { name: /ENG-123/i });
  await expect(startItem).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /open in browser/i })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /open in app/i })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /copy link/i })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /open in original workspace/i })).toHaveCount(0);

  await startItem.click();
  await expect(menu).toBeHidden();

  await expect
    .poll(() =>
      page.evaluate(() =>
        (
          window as unknown as {
            __linearLinkCt: {
              snapshot(): {
                showCreateModal: boolean;
                pendingLinearPrefill: {
                  workspace?: string;
                  identifier: string;
                  url: string;
                } | null;
              };
            };
          }
        ).__linearLinkCt.snapshot(),
      ),
    )
    .toEqual({
      showCreateModal: true,
      pendingLinearPrefill: {
        workspace: 'acme',
        identifier: 'ENG-123',
        url: 'https://linear.app/acme/issue/ENG-123/dark-mode-toggle-flickers',
      },
    });
});
