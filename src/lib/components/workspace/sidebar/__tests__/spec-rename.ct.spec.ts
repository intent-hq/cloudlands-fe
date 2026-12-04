import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '../../../../../test/ct-test';
import Harness from './SpecRenameHarness.svelte';

test.use({ viewport: { width: 760, height: 560 }, reducedMotion: 'reduce' });

const applied = { ok: true, noteId: 'spec', title: 'Plan' };
const skipped = {
  ok: true,
  noteId: 'spec',
  skipped: true,
  reason: 'spec title cannot be modified',
};

const sidebar = (page: Page) => page.locator('[data-sidebar]');
const tabBar = (page: Page) => page.locator('[data-tab-bar]');
const specRow = (page: Page) => sidebar(page).locator('[data-note-id="spec"]');

async function renameSpecFromSidebar(page: Page, title: string) {
  await specRow(page).getByRole('button', { name: 'Spec', exact: true }).dblclick();
  const input = sidebar(page).getByRole('textbox');
  await expect(input).toBeFocused();
  await input.fill(title);
  await input.press('Enter');
}

async function taskProgressTooltip(page: Page) {
  return specRow(page)
    .getByTitle(/complete/)
    .getAttribute('title');
}

test('renames the spec from the sidebar and shows the new title everywhere', async ({
  mount,
  page,
}) => {
  await mount(Harness, {
    props: { workspaceId: 'spec-applied' },
    hooksConfig: { mockBackend: { 'note.updateMetadata': applied } },
  });
  await expect(tabBar(page).getByText('Spec', { exact: true }).first()).toBeVisible();
  const progressBefore = await taskProgressTooltip(page);
  expect(progressBefore).toBeTruthy();

  await renameSpecFromSidebar(page, 'Plan');

  await expect(specRow(page)).toContainText('Plan');
  await expect(specRow(page).getByText('Spec', { exact: true })).toBeVisible();
  await expect(tabBar(page).getByText('Plan', { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-chat]').getByText('Plan', { exact: true })).toBeVisible();
  expect(await taskProgressTooltip(page)).toBe(progressBefore);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

  await specRow(page).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.locator('[data-chat]').getByText('Please review the plan.').dblclick();
  const editor = page.locator('[data-chat]');
  await expect(editor.getByText('Plan', { exact: true })).toBeVisible();
  await expect(editor.getByText('Spec', { exact: true })).toHaveCount(0);
});

test('rolls back the title and shows an error when the daemon skips the rename', async ({
  mount,
  page,
}) => {
  await mount(Harness, {
    props: { workspaceId: 'spec-skipped' },
    hooksConfig: { mockBackend: { 'note.updateMetadata': skipped } },
  });

  await renameSpecFromSidebar(page, 'Plan');

  const toast = page.locator('[data-sonner-toast]');
  await expect(toast).toContainText('Failed to update note title');
  await expect(toast).toContainText('Update Intent on the connected computer to rename the spec.');
  await expect(specRow(page)).toContainText('Spec');
  await expect(specRow(page)).not.toContainText('Plan');
  await expect(tabBar(page).getByText('Plan', { exact: true })).toHaveCount(0);
});

async function saveShot(page: Page, info: TestInfo, name: string) {
  const body = await page.locator('[data-spec-rename]').screenshot();
  await info.attach(name, { body, contentType: 'image/png' });
  const dir = process.env.SPEC_RENAME_SHOT_DIR;
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${name}.png`), body);
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`renamed spec evidence (${theme})`, async ({ mount, page }, info) => {
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: theme });
    if (theme === 'dark') {
      await page.evaluate(() => document.documentElement.classList.add('dark'));
    }
    await mount(Harness, {
      props: { workspaceId: `spec-${theme}`, specTitle: 'Plan' },
    });
    await expect(sidebar(page)).toBeVisible();
    await saveShot(page, info, `spec-renamed-${theme}`);
  });
}
