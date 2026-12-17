import { expect, test } from '../../../../test/ct-test';
import Harness from './linear-link-hover.test-harness.svelte';

test('hovering a Linear issue link shows the Linear hover card with metadata and actions hint', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(Harness);

  await component.getByTestId('linear-issue-link').hover();

  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('ENG-123');
  await expect(tooltip).toContainText('Engineering');
  await expect(tooltip).toContainText('In Progress');
  await expect(tooltip).toContainText('Dark mode toggle flickers on first paint');
  await expect(tooltip).toContainText('High');
  await expect(tooltip).toContainText('Mona Octocat');
  await expect(tooltip).toContainText(/Click for actions/i);
});

test('hovering a Linear issue link shows an unavailable card when Linear details cannot load', async ({
  mount,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const component = await mount(Harness, { props: { failPreview: true } });

  await component.getByTestId('linear-issue-link').hover();

  const tooltip = page.getByRole('tooltip');
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toContainText('ENG-123');
  await expect(tooltip).toContainText(/Linear/i);
  await expect(tooltip).toContainText(/Click for actions/i);
});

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
